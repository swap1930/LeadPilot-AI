import hashlib
import hmac
import json
from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status

from app.config import get_settings
from app.db import get_db, save_local_snapshot
from app.schemas import WebhookEventPayload
from app.security import get_current_user, utc_now
from app.services.tracking_service import record_activity, record_inbound_reply

router = APIRouter(tags=["Integrations & Webhooks"])


@router.get("/api/integrations")
def list_integrations(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    email_connection = db.channel_connections.find_one(
        {"user_id": current_user["_id"], "channel": "email", "provider": "smtp"}
    )
    settings = get_settings()
    system_default_available = all(
        value.strip()
        for value in (
            settings.SMTP_HOST,
            settings.SMTP_USERNAME,
            settings.SMTP_PASSWORD,
            settings.SMTP_FROM_EMAIL,
        )
    )
    email_configured = bool(email_connection) or system_default_available
    return {
        "integrations": [
            {
                "channel": "email",
                "display_name": "Email (SMTP)",
                "connection_status": "configured" if email_configured else "not_configured",
                "provider": "smtp",
                "provider_account_id": None,
                "oauth_configured": False,
                "notes": "Approved email drafts use your personal SMTP settings or the configured system default. Replies must be logged manually.",
            },
            {
                "channel": "whatsapp",
                "display_name": "WhatsApp Click to Chat",
                "connection_status": "manual",
                "provider": "whatsapp_link",
                "provider_account_id": None,
                "oauth_configured": False,
                "notes": "Opens a prefilled WhatsApp chat to the prospect; review and press Send in WhatsApp.",
            },
            {
                "channel": "instagram",
                "display_name": "Instagram Profile",
                "connection_status": "manual",
                "provider": "instagram_profile_link",
                "provider_account_id": None,
                "oauth_configured": False,
                "notes": "Opens the prospect profile and copies your prepared text; click Message and send it manually.",
            },
        ]
    }


@router.post("/api/integrations/{channel}/disconnect")
def disconnect_channel(
    channel: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    db.channel_connections.delete_one({"user_id": current_user["_id"], "channel": channel})
    save_local_snapshot()
    return {"channel": channel, "connection_status": "disconnected"}


def _verify_hmac_signature(raw_body: bytes, signature_header: Optional[str], secret: str) -> bool:
    if not signature_header:
        return False
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    provided = signature_header.replace("sha256=", "").strip()
    return hmac.compare_digest(expected, provided)


@router.post("/api/webhooks/{provider}")
async def handle_provider_webhook(
    provider: str,
    request: Request,
    x_webhook_signature: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    settings = get_settings()
    raw_body = await request.body()
    if not _verify_hmac_signature(raw_body, x_webhook_signature, settings.WEBHOOK_SECRET):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook signature.",
        )

    payload = WebhookEventPayload.model_validate(json.loads(raw_body.decode("utf-8")))
    db = get_db()
    if db.activities.find_one({"details.webhook_event_id": payload.event_id}):
        return {"status": "duplicate_ignored", "event_id": payload.event_id}

    msg = None
    if payload.provider_message_id:
        msg = db.messages.find_one({"provider_message_id": payload.provider_message_id})
    if not msg:
        return {"status": "ignored_unknown_message", "event_id": payload.event_id}

    now = payload.occurred_at or utc_now()
    user_id = msg["user_id"]
    prospect = db.prospects.find_one({"_id": msg["prospect_id"], "user_id": user_id})

    if payload.event_type in ("delivered", "bounced", "failed"):
        updates: dict[str, Any] = {"status": payload.event_type, "updated_at": now}
        if payload.event_type == "delivered":
            updates["delivered_at"] = now
        if payload.error_reason:
            updates["error_reason"] = payload.error_reason
        db.messages.update_one({"_id": msg["_id"]}, {"$set": updates})
        record_activity(
            db,
            user_id=user_id,
            prospect_id=msg["prospect_id"],
            campaign_id=msg.get("campaign_id"),
            activity_type=f"webhook_{payload.event_type}",
            details={"webhook_event_id": payload.event_id, "provider": provider, "message_id": msg["_id"]},
        )
    elif payload.event_type == "reply_received" and prospect and payload.content:
        record_inbound_reply(
            db,
            user_id=user_id,
            prospect=prospect,
            channel=msg["channel"],
            content=payload.content,
            campaign_id=msg.get("campaign_id"),
            provider_message_id=payload.provider_message_id,
        )

    save_local_snapshot()
    return {"status": "processed", "event_id": payload.event_id, "event_type": payload.event_type}
