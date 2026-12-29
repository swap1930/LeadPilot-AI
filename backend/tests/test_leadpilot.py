import json
from datetime import timedelta
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.db import _normalize_mongodb_uri, get_db, init_db, reset_db_for_tests
from app.main import app as deployed_app, create_app
from app.security import decrypt_secret, utc_now
from app.config import Settings
from app.services.email_service import SMTPNotConfiguredError, send_email
from app.services.enrichment_service import extract_contacts_from_html
from app.services.outreach_service import get_prospect_target_contact, normalize_email_recipients


def test_email_recipients_are_deduplicated_and_kept_complete():
    raw_addresses = "info@sample.com; sales@sample.com, INFO@SAMPLE.COM"
    recipients = normalize_email_recipients(raw_addresses)
    assert recipients == ["info@sample.com", "sales@sample.com"]
    assert get_prospect_target_contact(None, {"email": raw_addresses}, "email") == "; ".join(recipients)


def test_send_email_delivers_once_to_each_distinct_recipient():
    settings = Settings(
        SMTP_HOST="smtp.example.com",
        SMTP_PORT=25,
        SMTP_USERNAME="sender@example.com",
        SMTP_PASSWORD="secret",
        SMTP_FROM_EMAIL="sender@example.com",
        SMTP_FROM_NAME="Sender",
        SMTP_USE_SSL=False,
        SMTP_USE_STARTTLS=False,
    )
    with patch("app.services.email_service.smtplib.SMTP") as smtp_factory:
        smtp_factory.return_value.__enter__.return_value.send_message.return_value = {}
        message_id = send_email(
            "first@example.com; second@example.net; FIRST@example.com",
            "Hello",
            "Test message",
            settings,
        )

    assert message_id
    smtp_server = smtp_factory.return_value.__enter__.return_value
    sent_message = smtp_server.send_message.call_args.args[0]
    assert sent_message["To"] == "first@example.com, second@example.net"
    assert smtp_server.send_message.call_args.kwargs["to_addrs"] == [
        "first@example.com",
        "second@example.net",
    ]


@pytest.fixture()
def client():
    reset_db_for_tests()
    app = create_app()
    with TestClient(app) as tc:
        yield tc


def test_health_endpoint_does_not_require_database_startup():
    app = create_app()
    with patch("app.db.init_db") as initialize_database, patch("app.main.start_scheduler"), patch(
        "app.main.stop_scheduler"
    ):
        with TestClient(app) as test_client:
            response = test_client.get("/api/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    initialize_database.assert_not_called()


def test_unhandled_auth_errors_include_cors_headers(monkeypatch):
    def fail_database():
        raise RuntimeError("database unavailable")

    monkeypatch.setattr("app.routers.auth.get_db", fail_database)
    with TestClient(deployed_app, raise_server_exceptions=False) as test_client:
        response = test_client.post(
            "/api/auth/login",
            json={"email": "missing-user@example.com", "password": "NotARealPassword123!"},
            headers={"Origin": "http://localhost:5173"},
        )

    assert response.status_code == 500
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_init_db_rejects_invalid_mongodb_uri_with_actionable_error(monkeypatch):
    monkeypatch.setattr("app.db._db", None)
    monkeypatch.setattr(
        "app.db.get_settings",
        lambda: Settings(MONGODB_URI="https://cluster0.example.mongodb.net"),
    )
    with patch("app.db.MongoClient") as mongo_client:
        with pytest.raises(ValueError, match="MONGODB_URI.*mongodb\\+srv://"):
            init_db()

    mongo_client.assert_not_called()


@pytest.mark.parametrize(
    ("raw_uri", "expected_uri"),
    [
        ("mongodb+srv://cluster.example.mongodb.net/app", "mongodb+srv://cluster.example.mongodb.net/app"),
        ("cluster.example.mongodb.net/app", "mongodb+srv://cluster.example.mongodb.net/app"),
        (
            'MONGODB_URI="cluster.example.mongodb.net/app"',
            "mongodb+srv://cluster.example.mongodb.net/app",
        ),
    ],
)
def test_normalize_mongodb_uri(raw_uri, expected_uri):
    assert _normalize_mongodb_uri(raw_uri) == expected_uri


def test_normalize_mongodb_uri_rejects_non_mongodb_url():
    with pytest.raises(ValueError, match="Invalid MONGODB_URI"):
        _normalize_mongodb_uri("https://cluster.example.mongodb.net")


def _signup_and_headers(client: TestClient, email: str, name: str = "Test User") -> dict[str, str]:
    resp = client.post(
        "/api/auth/signup",
        json={"name": name, "email": email, "password": "StrongPassword123!"},
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_auth_and_user_isolation(client: TestClient):
    headers_a = _signup_and_headers(client, "alice@example.com", "Alice")
    headers_b = _signup_and_headers(client, "bob@example.com", "Bob")

    # Seed a business directly
    db = get_db()
    db.businesses.insert_one(
        {
            "_id": "biz_test_1",
            "name": "Spice Garden",
            "normalized_name": "spice garden",
            "category": "Restaurant",
            "address": "FC Road, Pune",
            "location": {"city": "Pune", "area": "FC Road"},
            "website_status": "not_checked",
            "email": "hello@spicegarden.example",
            "phone": "+91-20-12345678",
        }
    )

    # Alice saves prospect and creates campaign
    p_resp = client.post("/api/prospects", json={"business_id": "biz_test_1", "notes": "Great fit"}, headers=headers_a)
    assert p_resp.status_code == 201
    prospect_id = p_resp.json()["prospect"]["id"]

    c_resp = client.post(
        "/api/campaigns",
        json={
            "name": "Pune Restaurants",
            "channel": "email",
            "offer_summary": "Mobile-friendly restaurant websites",
            "prospect_ids": [prospect_id, prospect_id],
        },
        headers=headers_a,
    )
    assert c_resp.status_code == 201
    campaign_id = c_resp.json()["campaign"]["id"]

    campaign_detail = client.get(f"/api/campaigns/{campaign_id}", headers=headers_a).json()
    assert campaign_detail["campaign"]["offer_summary"] == "Mobile-friendly restaurant websites"
    assert [prospect["id"] for prospect in campaign_detail["prospects"]] == [prospect_id]
    assert campaign_detail["messages"] == []

    campaign_list = client.get("/api/campaigns", headers=headers_a).json()["campaigns"]
    assert campaign_list[0]["prospect_count"] == 1
    assert campaign_list[0]["sent_count"] == 0
    assert campaign_list[0]["reply_count"] == 0

    # Bob cannot see or access Alice's prospect or campaign
    bob_prospects = client.get("/api/prospects", headers=headers_b)
    assert bob_prospects.status_code == 200
    assert bob_prospects.json()["total"] == 0

    assert client.get(f"/api/prospects/{prospect_id}", headers=headers_b).status_code == 404
    assert client.get(f"/api/campaigns/{campaign_id}", headers=headers_b).status_code == 404


def test_campaign_member_removal_and_campaign_deletion_preserve_outreach_history(client: TestClient):
    headers = _signup_and_headers(client, "campaign-owner@example.com", "Campaign Owner")
    db = get_db()
    db.businesses.insert_one(
        {
            "_id": "biz_campaign_cleanup",
            "name": "Campaign Cleanup Cafe",
            "category": "Cafe",
            "address": "Pune",
            "location": {"city": "Pune"},
            "website_status": "not_checked",
            "email": "owner@cleanup.example",
        }
    )
    prospect_id = client.post(
        "/api/prospects",
        json={"business_id": "biz_campaign_cleanup"},
        headers=headers,
    ).json()["prospect"]["id"]
    campaign_id = client.post(
        "/api/campaigns",
        json={"name": "Cleanup campaign", "prospect_ids": [prospect_id]},
        headers=headers,
    ).json()["campaign"]["id"]

    remove_response = client.delete(
        f"/api/campaigns/{campaign_id}/prospects/{prospect_id}",
        headers=headers,
    )
    assert remove_response.status_code == 200
    assert client.get(f"/api/campaigns/{campaign_id}", headers=headers).json()["prospects"] == []
    assert client.get(f"/api/prospects/{prospect_id}", headers=headers).status_code == 200
    assert client.post(
        "/api/outreach/draft",
        json={"campaign_id": campaign_id, "prospect_id": prospect_id, "channel": "email", "use_ai": False},
        headers=headers,
    ).status_code == 400

    client.post(
        f"/api/campaigns/{campaign_id}/prospects",
        json={"prospect_ids": [prospect_id]},
        headers=headers,
    )
    db.messages.insert_one(
        {
            "_id": "msg_campaign_cleanup",
            "user_id": db.users.find_one({"email": "campaign-owner@example.com"})["_id"],
            "campaign_id": campaign_id,
            "prospect_id": prospect_id,
            "direction": "outbound",
            "status": "sent",
        }
    )

    delete_response = client.delete(f"/api/campaigns/{campaign_id}", headers=headers)
    assert delete_response.status_code == 200
    assert client.get(f"/api/campaigns/{campaign_id}", headers=headers).status_code == 404
    assert client.get(f"/api/prospects/{prospect_id}", headers=headers).status_code == 200
    assert db.messages.find_one({"_id": "msg_campaign_cleanup"})["campaign_id"] is None


def test_delete_search_history_is_user_scoped(client: TestClient):
    headers_a = _signup_and_headers(client, "search-owner@example.com", "Search Owner")
    headers_b = _signup_and_headers(client, "other-search-user@example.com", "Other User")
    db = get_db()
    user_a = db.users.find_one({"email": "search-owner@example.com"})
    db.saved_searches.insert_one(
        {
            "_id": "search_history_delete_test",
            "user_id": user_a["_id"],
            "business_type": "Restaurants",
            "location": "Pune",
            "result_business_ids": [],
            "result_count": 0,
            "is_saved": True,
            "created_at": utc_now(),
        }
    )

    denied = client.delete("/api/searches/search_history_delete_test", headers=headers_b)
    assert denied.status_code == 404
    assert db.saved_searches.find_one({"_id": "search_history_delete_test"}) is not None

    deleted = client.delete("/api/searches/search_history_delete_test", headers=headers_a)
    assert deleted.status_code == 200
    assert deleted.json()["status"] == "deleted"
    assert db.saved_searches.find_one({"_id": "search_history_delete_test"}) is None


def test_business_search_normalization_dedup_and_honest_website_status(client: TestClient):
    headers = _signup_and_headers(client, "searcher@example.com", "Searcher")

    mock_geo = {"lat": 18.5204, "lon": 73.8567, "display_name": "Pune, Maharashtra, India", "city": "Pune"}
    mock_overpass = [
        {
            "type": "node",
            "id": 101,
            "lat": 18.521,
            "lon": 73.857,
            "tags": {
                "name": "Good Luck Cafe",
                "amenity": "cafe",
                "addr:street": "FC Road",
                "addr:city": "Pune",
                "phone": "+91 20 2565 1111",
            },
        },
        {
            "type": "node",
            "id": 102,
            "lat": 18.522,
            "lon": 73.858,
            "tags": {
                "name": "Good Luck Cafe",
                "amenity": "cafe",
                "addr:city": "Pune",
            },
        },
        {
            "type": "node",
            "id": 103,
            "lat": 18.523,
            "lon": 73.859,
            "tags": {
                "name": "Vaishali Restaurant",
                "amenity": "restaurant",
                "website": "https://vaishali.example",
                "email": "info@vaishali.example",
            },
        },
    ]

    with patch("app.routers.discovery.geocode_location", new=AsyncMock(return_value=mock_geo)), patch(
        "app.routers.discovery.query_overpass_businesses", new=AsyncMock(return_value=mock_overpass)
    ):
        resp = client.post(
            "/api/search/businesses",
            json={"business_type": "restaurants", "location": "Pune", "save_search": True},
            headers=headers,
        )

    assert resp.status_code == 200, resp.text
    data = resp.json()
    # Deduplicated 3 elements into 2 unique businesses
    assert data["total"] == 2
    by_name = {r["name"]: r for r in data["results"]}

    # Missing website tag in OSM must be 'not_checked', NOT 'no_website_found'
    assert by_name["Good Luck Cafe"]["website_status"] == "not_checked"
    assert by_name["Good Luck Cafe"]["whatsapp"] is None
    assert by_name["Vaishali Restaurant"]["website_status"] == "website_found"
    assert by_name["Vaishali Restaurant"]["email"] == "info@vaishali.example"

    # Filter 'no_website_verified' must exclude 'not_checked' businesses
    with patch("app.routers.discovery.geocode_location", new=AsyncMock(return_value=mock_geo)), patch(
        "app.routers.discovery.query_overpass_businesses", new=AsyncMock(return_value=mock_overpass)
    ):
        filtered_resp = client.post(
            "/api/search/businesses",
            json={
                "business_type": "restaurants",
                "location": "Pune",
                "filters": {"website_filter": "no_website_verified"},
            },
            headers=headers,
        )
    assert filtered_resp.status_code == 200
    assert filtered_resp.json()["total"] == 0


def test_streaming_business_search_returns_incremental_result_events(client: TestClient):
    headers = _signup_and_headers(client, "stream-searcher@example.com", "Stream Searcher")
    mock_geo = {"lat": 18.5204, "lon": 73.8567, "display_name": "Pune, Maharashtra, India", "city": "Pune"}
    mock_elements = [
        {
            "type": "node",
            "id": 201,
            "lat": 18.521,
            "lon": 73.857,
            "tags": {"name": "First Cafe", "amenity": "cafe", "addr:city": "Pune"},
        },
        {
            "type": "node",
            "id": 202,
            "lat": 18.522,
            "lon": 73.858,
            "tags": {"name": "Second Cafe", "amenity": "cafe", "addr:city": "Pune"},
        },
    ]

    async def mock_stream(**_kwargs):
        for element in mock_elements:
            yield element

    with patch("app.routers.discovery.geocode_location", new=AsyncMock(return_value=mock_geo)), patch(
        "app.routers.discovery.stream_overpass_businesses", new=mock_stream
    ):
        response = client.post(
            "/api/search/businesses/stream",
            json={"business_type": "cafes", "location": "Pune"},
            headers=headers,
        )

    assert response.status_code == 200, response.text
    events = [json.loads(line) for line in response.text.splitlines()]
    assert events[0]["type"] == "meta"
    results = [event["business"] for event in events if event["type"] == "result"]
    assert [business["name"] for business in results] == ["First Cafe", "Second Cafe"]
    assert events[-1]["type"] == "complete"
    assert events[-1]["total"] == 2


def test_streaming_business_search_keeps_auto_enrichment_incremental(client: TestClient):
    headers = _signup_and_headers(client, "stream-enrichment@example.com", "Stream Enrichment")
    mock_geo = {"lat": 18.5204, "lon": 73.8567, "display_name": "Pune, Maharashtra, India", "city": "Pune"}
    mock_element = {
        "type": "node",
        "id": 203,
        "lat": 18.521,
        "lon": 73.857,
        "tags": {"name": "Enriched Cafe", "amenity": "cafe", "addr:city": "Pune"},
    }

    async def mock_stream(**_kwargs):
        yield mock_element

    with patch("app.routers.discovery.geocode_location", new=AsyncMock(return_value=mock_geo)), patch(
        "app.routers.discovery.stream_overpass_businesses", new=mock_stream
    ), patch("app.routers.discovery.enrich_business_record", new=AsyncMock()) as enrich:
        response = client.post(
            "/api/search/businesses/stream",
            json={
                "business_type": "cafes",
                "location": "Pune",
                "filters": {"enrich_contacts": True},
            },
            headers=headers,
        )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/x-ndjson")
    events = [json.loads(line) for line in response.text.splitlines()]
    assert [event["type"] for event in events] == ["meta", "result", "update", "complete"]
    assert events[1]["business"]["name"] == "Enriched Cafe"
    assert events[2]["business"]["id"] == events[1]["business"]["id"]
    enrich.assert_awaited_once()


def test_html_contact_extraction_honesty():
    html_no_wa = """
    <html><body>
      <a href="tel:+919876543210">Call Us</a>
      <a href="mailto:Contact@CafePune.com">Email</a>
      <a href="https://instagram.com/cafepune">IG</a>
    </body></html>
    """
    parsed = extract_contacts_from_html(html_no_wa, "https://cafepune.com")
    assert parsed["emails"] == ["contact@cafepune.com"]
    assert parsed["phones"] == ["+919876543210"]
    assert parsed["whatsapp_links"] == []  # Must NOT assume phone == WhatsApp
    assert parsed["social_links"]["instagram"] == "https://instagram.com/cafepune"

    html_with_wa = """
    <html><body>
      <a href="https://wa.me/919876543210">WhatsApp Us</a>
    </body></html>
    """
    parsed_wa = extract_contacts_from_html(html_with_wa, "https://cafepune.com")
    assert parsed_wa["whatsapp_links"] == ["https://wa.me/919876543210"]


def test_outreach_approval_gate_suppression_duplicate_and_webhook(client: TestClient):
    headers = _signup_and_headers(client, "founder@agency.com", "Founder")
    db = get_db()
    db.businesses.insert_one(
        {
            "_id": "biz_outreach_1",
            "name": "Bistro Nine",
            "normalized_name": "bistro nine",
            "category": "Restaurant",
            "address": "Koregaon Park, Pune",
            "location": {"city": "Pune", "area": "Koregaon Park"},
            "website_status": "no_website_found",
            "email": "owner@bistronine.example",
            "phone": "+91 20 8888 9999",
            "social_profiles": {},
        }
    )

    pros_id = client.post("/api/prospects", json={"business_id": "biz_outreach_1"}, headers=headers).json()["prospect"]["id"]
    camp_id = client.post(
        "/api/campaigns",
        json={"name": "KP Outreach", "channel": "email", "prospect_ids": [pros_id]},
        headers=headers,
    ).json()["campaign"]["id"]

    # Draft message
    draft_resp = client.post(
        "/api/outreach/draft",
        json={"campaign_id": camp_id, "prospect_id": pros_id, "channel": "email", "use_ai": False},
        headers=headers,
    )
    assert draft_resp.status_code == 201
    msg_id = draft_resp.json()["message"]["id"]
    assert draft_resp.json()["message"]["status"] == "awaiting_approval"
    assert "Bistro Nine" in draft_resp.json()["message"]["content"]
    inbox_ids = [message["id"] for message in client.get("/api/inbox", headers=headers).json()["messages"]]
    assert msg_id not in inbox_ids
    assert client.get("/api/campaigns", headers=headers).json()["campaigns"][0]["awaiting_approval_count"] == 1

    whatsapp_draft = client.post(
        "/api/outreach/draft",
        json={"prospect_id": pros_id, "channel": "whatsapp", "use_ai": False},
        headers=headers,
    )
    assert whatsapp_draft.status_code == 201
    assert whatsapp_draft.json()["eligibility"]["eligible"] is True
    assert whatsapp_draft.json()["eligibility"]["target_contact"] == "+91 20 8888 9999"

    # Sending requires approval and SMTP configuration.
    unapproved_send = client.post(f"/api/outreach/{msg_id}/send", json={}, headers=headers)
    assert unapproved_send.status_code == 400

    # Approve message
    approve_resp = client.post(f"/api/outreach/{msg_id}/approve", headers=headers)
    assert approve_resp.status_code == 200
    assert approve_resp.json()["message"]["status"] == "approved"

    email_settings = {
        "host": "smtp.user.example",
        "port": 465,
        "username": "sender@user.example",
        "password": "user-specific-app-password",
        "from_email": "sender@user.example",
        "from_name": "Founder",
        "use_ssl": True,
        "use_starttls": False,
    }
    saved_email_settings = client.put("/api/settings/email", json=email_settings, headers=headers)
    assert saved_email_settings.status_code == 200, saved_email_settings.text
    assert saved_email_settings.json()["email_settings"]["configured"] is True
    assert "password" not in saved_email_settings.json()["email_settings"]

    with patch(
        "app.routers.campaigns_outreach.ensure_smtp_configured",
        side_effect=SMTPNotConfiguredError("SMTP settings missing."),
    ):
        not_configured = client.post(f"/api/outreach/{msg_id}/send", headers=headers)
    assert not_configured.status_code == 503

    with patch("app.routers.campaigns_outreach.ensure_smtp_configured"), patch(
        "app.routers.campaigns_outreach.send_email",
        return_value="<message-id@example.com>",
    ) as smtp_send:
        sent = client.post(f"/api/outreach/{msg_id}/send", headers=headers)
    assert sent.status_code == 200
    assert sent.json()["message"]["status"] == "sent"
    assert sent.json()["message"]["email_message_id"] == "<message-id@example.com>"
    smtp_send.assert_called_once()
    used_settings = smtp_send.call_args.kwargs["settings"]
    assert used_settings.SMTP_HOST == email_settings["host"]
    assert used_settings.SMTP_USERNAME == email_settings["username"]
    assert used_settings.SMTP_PASSWORD == email_settings["password"]
    assert used_settings.SMTP_FROM_EMAIL == email_settings["from_email"]
    inbox_ids = [message["id"] for message in client.get("/api/inbox", headers=headers).json()["messages"]]
    assert msg_id in inbox_ids

    # Duplicate campaign draft is blocked after the user confirms the first send.
    draft2 = client.post(
        "/api/outreach/draft",
        json={"campaign_id": camp_id, "prospect_id": pros_id, "channel": "email", "use_ai": False},
        headers=headers,
    )
    assert draft2.json()["eligibility"]["eligible"] is False
    msg2_id = draft2.json()["message"]["id"]
    approved_draft = client.post(f"/api/outreach/{msg2_id}/approve", headers=headers)
    assert approved_draft.status_code == 200
    inbox_ids = [message["id"] for message in client.get("/api/inbox", headers=headers).json()["messages"]]
    assert msg2_id not in inbox_ids
    with patch("app.routers.campaigns_outreach.ensure_smtp_configured"):
        assert client.post(f"/api/outreach/{msg2_id}/send", headers=headers).status_code == 400

    # Analytics reflects exact real event counts
    analytics = client.get("/api/analytics/overview", headers=headers).json()
    assert len(analytics["activity_trend"]) == 14
    assert "reply_classifications" in analytics
    assert analytics["metrics"]["messages_sent"] == 1
    assert analytics["metrics"]["messages_delivered"] == 0
    assert analytics["metrics"]["prospects_saved"] == 1

    # Opt-out reply automatically suppresses future outreach
    reply_resp = client.post(
        "/api/inbox/record-reply",
        json={"prospect_id": pros_id, "campaign_id": camp_id, "channel": "email", "content": "Please unsubscribe me."},
        headers=headers,
    )
    assert reply_resp.status_code == 201
    assert reply_resp.json()["message"]["classification"] == "unsubscribed"
    campaign_summary = client.get("/api/campaigns", headers=headers).json()["campaigns"][0]
    assert campaign_summary["sent_count"] == 1
    assert campaign_summary["reply_count"] == 1
    assert campaign_summary["awaiting_approval_count"] == 0
    pros_after = client.get(f"/api/prospects/{pros_id}", headers=headers).json()["prospect"]
    assert pros_after["excluded"] is True
    assert pros_after["channel_eligibility"]["email"]["eligible"] is False

    reply_id = reply_resp.json()["message"]["id"]
    inbox_ids = [m["id"] for m in client.get("/api/inbox", headers=headers).json()["messages"]]
    assert reply_id in inbox_ids
    assert msg_id in inbox_ids
    delete_resp = client.delete(f"/api/messages/{reply_id}", headers=headers)
    assert delete_resp.status_code == 200
    assert delete_resp.json()["status"] == "deleted"
    inbox_ids = [m["id"] for m in client.get("/api/inbox", headers=headers).json()["messages"]]
    assert reply_id not in inbox_ids
    assert msg_id in inbox_ids
    delete_chat_resp = client.request(
        "DELETE",
        "/api/inbox/conversations",
        json={"prospect_id": pros_id, "channel": "email"},
        headers=headers,
    )
    assert delete_chat_resp.status_code == 200
    assert delete_chat_resp.json()["deleted_count"] == 1
    inbox_ids = [m["id"] for m in client.get("/api/inbox", headers=headers).json()["messages"]]
    assert msg_id not in inbox_ids
    assert msg2_id not in inbox_ids


def test_manual_send_confirmation_records_approved_outreach(client: TestClient):
    headers = _signup_and_headers(client, "manual-send@example.com", "Manual Sender")
    db = get_db()
    db.businesses.insert_one(
        {
            "_id": "biz_manual_send",
            "name": "Manual Send Cafe",
            "category": "Cafe",
            "phone": "+14155550123",
        }
    )
    prospect_id = client.post(
        "/api/prospects",
        json={"business_id": "biz_manual_send"},
        headers=headers,
    ).json()["prospect"]["id"]
    db.messages.insert_one(
        {
            "_id": "msg_manual_send",
            "user_id": db.users.find_one({"email": "manual-send@example.com"})["_id"],
            "prospect_id": prospect_id,
            "channel": "whatsapp",
            "direction": "outbound",
            "status": "approved",
            "content": "Hello",
            "created_at": utc_now(),
        }
    )

    response = client.post("/api/outreach/msg_manual_send/manual-sent", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["message"]["status"] == "sent"
    assert response.json()["message"]["manual_send_confirmed"] is True
    assert client.post("/api/outreach/msg_manual_send/manual-sent", headers=headers).status_code == 200


def test_follow_up_waiting_period(client: TestClient):
    headers = _signup_and_headers(client, "followup@agency.com", "FollowUp")
    db = get_db()
    db.businesses.insert_one(
        {
            "_id": "biz_fu_1",
            "name": "Apex Gym",
            "normalized_name": "apex gym",
            "category": "Gym",
            "address": "Baner, Pune",
            "location": {"city": "Pune"},
            "website_status": "not_checked",
            "email": "info@apexgym.example",
        }
    )
    pros_id = client.post("/api/prospects", json={"business_id": "biz_fu_1"}, headers=headers).json()["prospect"]["id"]
    user = db.users.find_one({"email": "followup@agency.com"})
    campaign_id = "camp_followup_test"
    db.campaigns.insert_one(
        {
            "_id": campaign_id,
            "user_id": user["_id"],
            "follow_up_wait_days": 5,
        }
    )

    # The temporary follow-up window is one minute, regardless of the campaign's five-day setting.
    old_time = utc_now() - timedelta(minutes=2)
    db.messages.insert_one(
        {
            "_id": "msg_old_1",
            "user_id": user["_id"],
            "prospect_id": pros_id,
            "channel": "email",
            "campaign_id": campaign_id,
            "direction": "outbound",
            "subject": "Website proposal",
            "content": "Initial note",
            "status": "sent",
            "sent_at": old_time,
            "created_at": old_time,
        }
    )

    fu_resp = client.get("/api/follow-ups", headers=headers)
    assert fu_resp.status_code == 200
    due = fu_resp.json()["due_follow_ups"]
    assert len(due) == 1
    assert due[0]["business_name"] == "Apex Gym"
    assert due[0]["last_sent_message"]["subject"] == "Website proposal"
    assert due[0]["last_sent_message"]["content"] == "Initial note"
    assert due[0]["is_due"] is True
    assert due[0]["wait_minutes"] == 1
    assert due[0]["channel"] == "email"

    db.businesses.insert_one(
        {
            "_id": "biz_fu_waiting",
            "name": "Waiting Reply Cafe",
            "category": "Cafe",
            "address": "Pune",
            "location": {"city": "Pune"},
            "website_status": "not_checked",
            "email": "hello@waiting.example",
        }
    )
    waiting_prospect_id = client.post(
        "/api/prospects",
        json={"business_id": "biz_fu_waiting"},
        headers=headers,
    ).json()["prospect"]["id"]
    recent_time = utc_now()
    db.messages.insert_one(
        {
            "_id": "msg_waiting_reply",
            "user_id": user["_id"],
            "prospect_id": waiting_prospect_id,
            "channel": "email",
            "direction": "outbound",
            "content": "Recent message awaiting a response.",
            "status": "sent",
            "sent_at": recent_time,
            "created_at": recent_time,
        }
    )
    refreshed_due = client.get("/api/follow-ups", headers=headers).json()["due_follow_ups"]
    waiting_item = next(item for item in refreshed_due if item["prospect_id"] == waiting_prospect_id)
    assert waiting_item["is_due"] is False
    assert waiting_item["last_sent_message"]["content"] == "Recent message awaiting a response."
    assert waiting_item["channel"] == "email"
    too_early = client.post(
        "/api/follow-ups/draft",
        json={"prospect_id": waiting_prospect_id, "channel": "email"},
        headers=headers,
    )
    assert too_early.status_code == 400
    db.messages.insert_one(
        {
            "_id": "msg_waiting_reply_received",
            "user_id": user["_id"],
            "prospect_id": waiting_prospect_id,
            "channel": "email",
            "direction": "inbound",
            "content": "Thanks, I will review this.",
            "status": "reply_received",
            "created_at": utc_now(),
        }
    )
    after_reply = client.get("/api/follow-ups", headers=headers).json()["due_follow_ups"]
    assert all(item["prospect_id"] != waiting_prospect_id for item in after_reply)

    db.businesses.insert_one(
        {
            "_id": "biz_fu_exhausted",
            "name": "Exhausted Follow-up Prospect",
            "category": "Cafe",
            "address": "Pune",
            "location": {"city": "Pune"},
            "website_status": "not_checked",
            "email": "hello@exhausted.example",
        }
    )
    exhausted_prospect_id = client.post(
        "/api/prospects",
        json={"business_id": "biz_fu_exhausted"},
        headers=headers,
    ).json()["prospect"]["id"]
    user_id = user["_id"]
    db.messages.insert_one(
        {
            "_id": "msg_exhausted_initial",
            "user_id": user_id,
            "prospect_id": exhausted_prospect_id,
            "channel": "email",
            "direction": "outbound",
            "content": "Initial message",
            "status": "sent",
            "sent_at": old_time,
            "created_at": old_time,
        }
    )
    for attempt in range(1, 4):
        sent_time = utc_now() - timedelta(minutes=2)
        db.messages.insert_one(
            {
                "_id": f"msg_exhausted_followup_{attempt}",
                "user_id": user_id,
                "prospect_id": exhausted_prospect_id,
                "channel": "email",
                "direction": "outbound",
                "content": f"Follow-up attempt {attempt}",
                "status": "sent",
                "is_follow_up": True,
                "sent_at": sent_time,
                "created_at": sent_time,
            }
        )
    exhausted_response = client.get("/api/follow-ups", headers=headers)
    assert exhausted_response.status_code == 200
    exhausted_items = exhausted_response.json()["exhausted_follow_ups"]
    exhausted_item = next(item for item in exhausted_items if item["prospect_id"] == exhausted_prospect_id)
    assert exhausted_item["follow_up_count"] == 3
    assert exhausted_item["is_exhausted"] is True
    assert all(item["prospect_id"] != exhausted_prospect_id for item in exhausted_response.json()["due_follow_ups"])
    blocked_draft = client.post(
        "/api/follow-ups/draft",
        json={"prospect_id": exhausted_prospect_id, "channel": "email"},
        headers=headers,
    )
    assert blocked_draft.status_code == 400
    db.messages.insert_one(
        {
            "_id": "msg_exhausted_fourth",
            "user_id": user_id,
            "prospect_id": exhausted_prospect_id,
            "channel": "email",
            "direction": "outbound",
            "content": "This follow-up must not send.",
            "status": "approved",
            "is_follow_up": True,
            "created_at": utc_now(),
        }
    )
    blocked_send = client.post("/api/outreach/msg_exhausted_fourth/send", headers=headers)
    assert blocked_send.status_code == 400
    dismissed = client.post(
        f"/api/follow-ups/{exhausted_prospect_id}/dismiss-exhausted",
        headers=headers,
    )
    assert dismissed.status_code == 200
    refreshed_exhausted = client.get("/api/follow-ups", headers=headers).json()["exhausted_follow_ups"]
    assert all(item["prospect_id"] != exhausted_prospect_id for item in refreshed_exhausted)

    follow_up_id = "msg_followup_test"
    db.messages.insert_one(
        {
            "_id": follow_up_id,
            "user_id": user["_id"],
            "campaign_id": campaign_id,
            "prospect_id": pros_id,
            "channel": "email",
            "direction": "outbound",
            "subject": "Following up",
            "content": "Just checking whether you saw my previous note.",
            "status": "approved",
            "is_follow_up": True,
            "created_at": utc_now(),
        }
    )
    with patch("app.routers.campaigns_outreach.ensure_smtp_configured"), patch(
        "app.routers.campaigns_outreach.send_email",
        return_value="<follow-up@example.com>",
    ):
        sent_follow_up = client.post(f"/api/outreach/{follow_up_id}/send", headers=headers)
    assert sent_follow_up.status_code == 200, sent_follow_up.text
    assert sent_follow_up.json()["message"]["status"] == "sent"
    follow_ups_after_send = client.get("/api/follow-ups", headers=headers).json()["due_follow_ups"]
    sent_item = next(item for item in follow_ups_after_send if item["prospect_id"] == pros_id)
    assert sent_item["is_due"] is False
    assert sent_item["follow_up_count"] == 1
    assert sent_item["last_sent_message"]["content"] == "Just checking whether you saw my previous note."
    assert sent_item["channel"] == "email"

    pending_draft_id = "msg_followup_cancel_draft"
    db.messages.insert_one(
        {
            "_id": pending_draft_id,
            "user_id": user["_id"],
            "campaign_id": campaign_id,
            "prospect_id": pros_id,
            "channel": "email",
            "direction": "outbound",
            "content": "A draft that the user decides not to send.",
            "status": "awaiting_approval",
            "is_follow_up": True,
            "created_at": utc_now(),
        }
    )
    cancelled_draft = client.delete(
        f"/api/follow-ups/drafts/{pending_draft_id}",
        headers=headers,
    )
    assert cancelled_draft.status_code == 200
    assert cancelled_draft.json()["status"] == "cancelled"
    assert client.delete(f"/api/follow-ups/drafts/{follow_up_id}", headers=headers).status_code == 404
    assert all(
        draft["id"] != pending_draft_id
        for draft in client.get("/api/follow-ups", headers=headers).json()["pending_drafts"]
    )

    assert any(
        item["prospect_id"] == pros_id
        for item in client.get("/api/follow-ups", headers=headers).json()["due_follow_ups"]
    )
    restart_before_cancel = utc_now() + timedelta(seconds=1)
    db.messages.insert_one(
        {
            "_id": "msg_followup_before_waiting_cancel",
            "user_id": user["_id"],
            "prospect_id": pros_id,
            "channel": "email",
            "direction": "outbound",
            "content": "Another outreach message before cancelling.",
            "status": "sent",
            "sent_at": restart_before_cancel,
            "created_at": restart_before_cancel,
        }
    )
    cancelled_waiting = client.post(f"/api/follow-ups/{pros_id}/cancel", headers=headers)
    assert cancelled_waiting.status_code == 200
    assert all(
        item["prospect_id"] != pros_id
        for item in client.get("/api/follow-ups", headers=headers).json()["due_follow_ups"]
    )
    restarted_time = utc_now() + timedelta(seconds=1)
    db.messages.insert_one(
        {
            "_id": "msg_followup_after_cancel",
            "user_id": user["_id"],
            "prospect_id": pros_id,
            "channel": "email",
            "direction": "outbound",
            "content": "A new message starts a new follow-up cycle.",
            "status": "sent",
            "sent_at": restarted_time,
            "created_at": restarted_time,
        }
    )
    restarted_queue = client.get("/api/follow-ups", headers=headers).json()["due_follow_ups"]
    assert any(item["prospect_id"] == pros_id for item in restarted_queue)


def test_profile_and_smtp_settings_are_saved_privately(client: TestClient):
    headers = _signup_and_headers(client, "settings-owner@example.com", "Settings Owner")
    profile_response = client.patch(
        "/api/settings/profile",
        json={
            "name": "Updated Owner",
            "company_name": "Example Studio",
            "service_offer": "Custom website design",
            "default_no_response_days": 7,
        },
        headers=headers,
    )
    assert profile_response.status_code == 200
    assert profile_response.json()["user"]["settings"]["profile_saved"] is True

    email_payload = {
        "host": "smtp.secure.example",
        "port": 587,
        "username": "owner@example.com",
        "password": "private-mail-password",
        "from_email": "owner@example.com",
        "from_name": "Example Studio",
        "use_ssl": False,
        "use_starttls": True,
    }
    saved = client.put("/api/settings/email", json=email_payload, headers=headers)
    assert saved.status_code == 200, saved.text
    settings_response = client.get("/api/settings/email", headers=headers)
    public_settings = settings_response.json()["email_settings"]
    assert public_settings["configured"] is True
    assert public_settings["host"] == email_payload["host"]
    assert "password" not in public_settings
    assert "password_encrypted" not in settings_response.text

    db = get_db()
    connection = db.channel_connections.find_one({"channel": "email", "provider": "smtp"})
    stored_password = connection["smtp"]["password_encrypted"]
    assert stored_password != email_payload["password"]
    assert decrypt_secret(stored_password) == email_payload["password"]

    updated = client.put(
        "/api/settings/email",
        json={**email_payload, "host": "smtp.updated.example", "password": ""},
        headers=headers,
    )
    assert updated.status_code == 200
    updated_connection = db.channel_connections.find_one({"channel": "email", "provider": "smtp"})
    assert updated_connection["smtp"]["password_encrypted"] == stored_password
    assert updated.json()["email_settings"]["host"] == "smtp.updated.example"

    other_headers = _signup_and_headers(client, "other-settings-owner@example.com", "Other Owner")
    other_settings = client.get("/api/settings/email", headers=other_headers).json()["email_settings"]
    assert other_settings["configured"] is False
