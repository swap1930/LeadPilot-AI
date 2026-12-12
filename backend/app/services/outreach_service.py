import base64
import logging
import smtplib
import uuid
from email.message import EmailMessage
from typing import Any, Optional

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.db import save_local_snapshot
from app.security import decrypt_secret, hash_contact_value, utc_now

logger = logging.getLogger(__name__)


def get_prospect_target_contact(db: Any, business: dict[str, Any], channel: str) -> Optional[str]:
    if channel == "email":
        return business.get("email")
    if channel == "whatsapp":
        return business.get("whatsapp")
    if channel == "instagram":
        return (business.get("social_profiles") or {}).get("instagram")
    return None


def is_suppressed(db: Any, user_id: str, channel: str, contact_value: Optional[str]) -> bool:
    if not contact_value:
        return False
    val_hash = hash_contact_value(contact_value)
    hit = db.suppression_list.find_one(
        {"user_id": user_id, "channel": channel, "contact_value_hash": val_hash}
    )
    return hit is not None


def add_suppression(db: Any, user_id: str, channel: str, contact_value: str, reason: str) -> None:
    val_hash = hash_contact_value(contact_value)
    db.suppression_list.update_one(
        {"user_id": user_id, "channel": channel, "contact_value_hash": val_hash},
        {
            "$setOnInsert": {
                "_id": f"sup_{uuid.uuid4().hex[:12]}",
                "user_id": user_id,
                "channel": channel,
                "contact_value_hash": val_hash,
                "reason": reason,
                "created_at": utc_now(),
            }
        },
        upsert=True,
    )
    save_local_snapshot()


def check_outreach_eligibility(
    db: Any,
    user_id: str,
    prospect: dict[str, Any],
    business: dict[str, Any],
    channel: str,
    campaign_id: Optional[str] = None,
) -> tuple[bool, list[str], Optional[str]]:
    reasons: list[str] = []
    if prospect.get("excluded") or prospect.get("status") == "excluded":
        reasons.append("Prospect is excluded from outreach.")

    target = get_prospect_target_contact(db, business, channel)
    if not target:
        if channel == "whatsapp":
            reasons.append("No verified WhatsApp contact found (a phone number alone does not prove WhatsApp availability).")
        elif channel == "instagram":
            reasons.append("No public Instagram profile or messaging eligibility found.")
        else:
            reasons.append(f"No public {channel} contact found for this business.")

    if target and is_suppressed(db, user_id, channel, target):
        reasons.append(f"Contact is on your {channel} suppression / opt-out list.")

    if campaign_id:
        existing_sent = db.messages.find_one(
            {
                "user_id": user_id,
                "campaign_id": campaign_id,
                "prospect_id": prospect["_id"],
                "channel": channel,
                "direction": "outbound",
                "status": {"$in": ["sent", "delivered", "queued"]},
            }
        )
        if existing_sent:
            reasons.append("An outbound message has already been sent to this prospect in this campaign.")

    return (len(reasons) == 0, reasons, target)


async def _send_via_gmail_api(
    access_token: str,
    sender_email: str,
    to_email: str,
    subject: str,
    body: str,
) -> str:
    msg = EmailMessage()
    msg["To"] = to_email
    msg["From"] = sender_email
    msg["Subject"] = subject
    msg.set_content(body)
    raw_b64 = base64.urlsafe_b64encode(msg.as_bytes()).decode("utf-8")

    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
            headers={"Authorization": f"Bearer {access_token}"},
            json={"raw": raw_b64},
        )
        resp.raise_for_status()
        data = resp.json()
    return data.get("id", f"gmail_{uuid.uuid4().hex[:12]}")


def _send_via_smtp(
    smtp_host: str,
    smtp_port: int,
    username: str,
    password: str,
    to_email: str,
    subject: str,
    body: str,
) -> str:
    msg = EmailMessage()
    msg["To"] = to_email
    msg["From"] = username
    msg["Subject"] = subject
    msg.set_content(body)
    msg_id = f"<{uuid.uuid4().hex}@leadpilot.local>"
    msg["Message-ID"] = msg_id

    with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as server:
        server.starttls()
        server.login(username, password)
        server.send_message(msg)
    return msg_id


async def execute_send_message(
    db: Any,
    user: dict[str, Any],
    message_doc: dict[str, Any],
    idempotency_key: Optional[str] = None,
) -> dict[str, Any]:
    """Enforces human approval, channel connection, suppression, and idempotency before sending."""
    user_id = user["_id"]

    # 1. Human approval gate
    if message_doc.get("status") not in ("approved", "queued"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Human review and approval are required before sending any outbound message.",
        )

    # 2. Idempotency check
    if idempotency_key:
        dup = db.messages.find_one(
            {
                "user_id": user_id,
                "idempotency_key": idempotency_key,
                "status": {"$in": ["sent", "delivered"]},
            }
        )
        if dup:
            return dup

    prospect = db.prospects.find_one({"_id": message_doc["prospect_id"], "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    business = db.businesses.find_one({"_id": prospect["business_id"]})
    if not business:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business record not found")

    channel = message_doc["channel"]
    eligible, reasons, target = check_outreach_eligibility(
        db,
        user_id=user_id,
        prospect=prospect,
        business=business,
        channel=channel,
        campaign_id=message_doc.get("campaign_id"),
    )
    if not eligible or not target:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="; ".join(reasons))

    # 3. Verify active channel connection
    conn = db.channel_connections.find_one({"user_id": user_id, "channel": channel})
    if not conn or conn.get("connection_status") != "connected":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{channel.title()} integration is not connected. Connect an authorized account in Settings before sending.",
        )

    now = utc_now()
    provider_message_id: Optional[str] = None

    try:
        if channel == "email":
            provider = conn.get("provider", "gmail_oauth")
            if provider == "gmail_oauth":
                enc_token = (conn.get("encrypted_tokens") or {}).get("access_token")
                if not enc_token:
                    raise ValueError("Missing Gmail OAuth access token. Please reconnect Gmail in Settings.")
                access_token = decrypt_secret(enc_token)
                provider_message_id = await _send_via_gmail_api(
                    access_token=access_token,
                    sender_email=conn["provider_account_id"],
                    to_email=target,
                    subject=message_doc.get("subject") or "Hello from LeadPilot AI",
                    body=message_doc["content"],
                )
            elif provider == "smtp_custom":
                enc_pw = (conn.get("encrypted_tokens") or {}).get("app_password")
                if not enc_pw or not conn.get("smtp_host"):
                    raise ValueError("Incomplete SMTP configuration. Please update Email Settings.")
                password = decrypt_secret(enc_pw)
                provider_message_id = _send_via_smtp(
                    smtp_host=conn["smtp_host"],
                    smtp_port=int(conn.get("smtp_port", 587)),
                    username=conn["provider_account_id"],
                    password=password,
                    to_email=target,
                    subject=message_doc.get("subject") or "Hello from LeadPilot AI",
                    body=message_doc["content"],
                )
            else:
                raise ValueError(f"Unsupported email provider '{provider}'.")
        elif channel in ("whatsapp", "instagram"):
            raise ValueError(
                f"{channel.title()} official Messaging API requires Meta Business verification and connected credentials before outbound sends."
            )
    except Exception as exc:
        logger.warning("Send failed for message %s: %s", message_doc["_id"], exc)
        db.messages.update_one(
            {"_id": message_doc["_id"]},
            {
                "$set": {
                    "status": "failed",
                    "error_reason": str(exc),
                    "idempotency_key": idempotency_key or message_doc.get("idempotency_key"),
                    "updated_at": now,
                }
            },
        )
        db.activities.insert_one(
            {
                "_id": f"act_{uuid.uuid4().hex[:12]}",
                "user_id": user_id,
                "prospect_id": prospect["_id"],
                "campaign_id": message_doc.get("campaign_id"),
                "activity_type": "message_failed",
                "details": {"message_id": message_doc["_id"], "channel": channel, "error": str(exc)},
                "created_at": now,
            }
        )
        save_local_snapshot()
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"Send failed: {exc}")

    # 4. Record successful provider handoff (sent != delivered)
    db.messages.update_one(
        {"_id": message_doc["_id"]},
        {
            "$set": {
                "status": "sent",
                "provider_message_id": provider_message_id,
                "idempotency_key": idempotency_key or message_doc.get("idempotency_key"),
                "sent_at": now,
                "error_reason": None,
                "updated_at": now,
            }
        },
    )
    if prospect.get("status") in ("new", "relevant"):
        db.prospects.update_one(
            {"_id": prospect["_id"]},
            {"$set": {"status": "contacted", "updated_at": now}},
        )
    if message_doc.get("campaign_id"):
        db.campaign_prospects.update_one(
            {"campaign_id": message_doc["campaign_id"], "prospect_id": prospect["_id"]},
            {"$set": {"status": "sent", "updated_at": now}},
        )
    db.activities.insert_one(
        {
            "_id": f"act_{uuid.uuid4().hex[:12]}",
            "user_id": user_id,
            "prospect_id": prospect["_id"],
            "campaign_id": message_doc.get("campaign_id"),
            "activity_type": "message_sent",
            "details": {
                "message_id": message_doc["_id"],
                "channel": channel,
                "recipient": target,
                "provider_message_id": provider_message_id,
            },
            "created_at": now,
        }
    )
    save_local_snapshot()
    return db.messages.find_one({"_id": message_doc["_id"]})
