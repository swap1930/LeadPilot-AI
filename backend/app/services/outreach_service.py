import uuid
from typing import Any, Optional

from app.db import save_local_snapshot
from app.security import hash_contact_value, utc_now


def normalize_email_recipients(value: str) -> list[str]:
    recipients: list[str] = []
    seen: set[str] = set()
    for raw_address in value.replace(",", ";").split(";"):
        address = raw_address.strip()
        normalized = address.casefold()
        if address and normalized not in seen:
            recipients.append(address)
            seen.add(normalized)
    return recipients


def get_prospect_target_contact(db: Any, business: dict[str, Any], channel: str) -> Optional[str]:
    if channel == "email":
        emails = normalize_email_recipients(business.get("email") or "")
        return "; ".join(emails) or None
    if channel == "whatsapp":
        return business.get("whatsapp") or business.get("phone")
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
            reasons.append("No WhatsApp or phone number is available for this business.")
        elif channel == "instagram":
            reasons.append("No public Instagram profile or messaging eligibility found.")
        else:
            reasons.append(f"No public {channel} contact found for this business.")

    if target:
        contacts = normalize_email_recipients(target) if channel == "email" else [target]
        if any(is_suppressed(db, user_id, channel, contact) for contact in contacts):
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
