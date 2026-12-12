import hashlib
import hmac
import json
import uuid
from typing import Any, Optional
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request, status

from app.config import get_settings
from app.db import get_db, save_local_snapshot
from app.schemas import EmailConnectRequest, WebhookEventPayload
from app.security import encrypt_secret, get_current_user, utc_now
from app.services.tracking_service import record_activity, record_inbound_reply

router = APIRouter(tags=["Integrations & Webhooks"])


@router.get("/api/integrations")
def list_integrations(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    settings = get_settings()
    user_id = current_user["_id"]
    stored = {c["channel"]: c for c in db.channel_connections.find({"user_id": user_id})}

    email_conn = stored.get("email")
    wa_conn = stored.get("whatsapp")
    ig_conn = stored.get("instagram")

    return {
        "integrations": [
            {
                "channel": "email",
                "display_name": "Email (Gmail API / SMTP)",
                "connection_status": email_conn.get("connection_status") if email_conn else "disconnected",
                "provider": email_conn.get("provider") if email_conn else None,
                "provider_account_id": email_conn.get("provider_account_id") if email_conn else None,
                "oauth_configured": bool(settings.GOOGLE_CLIENT_ID and settings.GOOGLE_CLIENT_SECRET),
                "notes": "Authorized Gmail API or SMTP credentials are encrypted at rest and never sent to the frontend.",
            },
            {
                "channel": "whatsapp",
                "display_name": "WhatsApp Business Cloud API",
                "connection_status": wa_conn.get("connection_status") if wa_conn else "requires_setup",
                "provider": "meta_cloud_api",
                "provider_account_id": wa_conn.get("provider_account_id") if wa_conn else None,
                "oauth_configured": False,
                "notes": "Requires an approved Meta Business account, WhatsApp Business phone number ID, and approved message templates.",
            },
            {
                "channel": "instagram",
                "display_name": "Instagram Messaging API",
                "connection_status": ig_conn.get("connection_status") if ig_conn else "requires_setup",
                "provider": "meta_instagram_api",
                "provider_account_id": ig_conn.get("provider_account_id") if ig_conn else None,
                "oauth_configured": False,
                "notes": "Requires Meta Instagram Professional account approval and eligible recipient messaging windows.",
            },
        ]
    }


@router.get("/api/integrations/email/oauth-url")
def get_gmail_oauth_url(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, str]:
    settings = get_settings()
    if not settings.GOOGLE_CLIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="GOOGLE_CLIENT_ID is not configured on the server. You can still connect custom SMTP credentials or configure Google OAuth in backend/.env.",
        )
    params = {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly",
        "access_type": "offline",
        "prompt": "consent",
        "state": current_user["_id"],
    }
    return {"auth_url": f"https://accounts.google.com/o/oauth2/v2/auth?{urlencode(params)}"}


@router.get("/api/integrations/email/callback")
async def gmail_oauth_callback(code: str, state: str) -> dict[str, Any]:
    settings = get_settings()
    if not settings.GOOGLE_CLIENT_ID or not settings.GOOGLE_CLIENT_SECRET:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Google OAuth is not configured.")

    async with httpx.AsyncClient(timeout=15) as client:
        token_resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": settings.GOOGLE_CLIENT_ID,
                "client_secret": settings.GOOGLE_CLIENT_SECRET,
                "redirect_uri": settings.GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
        )
        token_resp.raise_for_status()
        tokens = token_resp.json()

        profile_resp = await client.get(
            "https://gmail.googleapis.com/gmail/v1/users/me/profile",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        profile_resp.raise_for_status()
        email_addr = profile_resp.json().get("emailAddress", "")

    db = get_db()
    now = utc_now()
    db.channel_connections.update_one(
        {"user_id": state, "channel": "email"},
        {
            "$set": {
                "user_id": state,
                "channel": "email",
                "provider": "gmail_oauth",
                "provider_account_id": email_addr,
                "connection_status": "connected",
                "scopes": ["gmail.send", "gmail.readonly"],
                "encrypted_tokens": {
                    "access_token": encrypt_secret(tokens["access_token"]),
                    "refresh_token": encrypt_secret(tokens["refresh_token"]) if tokens.get("refresh_token") else None,
                },
                "updated_at": now,
            },
            "$setOnInsert": {"_id": f"conn_{uuid.uuid4().hex[:12]}", "created_at": now},
        },
        upsert=True,
    )
    save_local_snapshot()
    return {"status": "connected", "channel": "email", "account": email_addr}


@router.post("/api/integrations/email/connect")
def connect_email_channel(
    payload: EmailConnectRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    now = utc_now()

    encrypted_tokens: dict[str, Any] = {}
    if payload.provider == "gmail_oauth":
        if not payload.access_token:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="An authorized Gmail OAuth access token is required.",
            )
        encrypted_tokens["access_token"] = encrypt_secret(payload.access_token)
        if payload.refresh_token:
            encrypted_tokens["refresh_token"] = encrypt_secret(payload.refresh_token)
    elif payload.provider == "smtp_custom":
        if not payload.app_password or not payload.smtp_host:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="SMTP host and password/app password are required.",
            )
        encrypted_tokens["app_password"] = encrypt_secret(payload.app_password)

    db.channel_connections.update_one(
        {"user_id": user_id, "channel": "email"},
        {
            "$set": {
                "user_id": user_id,
                "channel": "email",
                "provider": payload.provider,
                "provider_account_id": payload.account_email,
                "smtp_host": payload.smtp_host,
                "smtp_port": payload.smtp_port,
                "connection_status": "connected",
                "scopes": ["send"],
                "encrypted_tokens": encrypted_tokens,
                "updated_at": now,
            },
            "$setOnInsert": {"_id": f"conn_{uuid.uuid4().hex[:12]}", "created_at": now},
        },
        upsert=True,
    )
    save_local_snapshot()
    return {
        "channel": "email",
        "connection_status": "connected",
        "provider": payload.provider,
        "provider_account_id": payload.account_email,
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

    # Idempotency check on event_id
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
