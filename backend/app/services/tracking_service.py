import uuid
from collections import Counter
from datetime import timedelta
from typing import Any, Optional

from app.db import save_local_snapshot
from app.security import ensure_utc, utc_now
from app.services.ai_service import classify_reply_text
from app.services.outreach_service import add_suppression, get_prospect_target_contact

FOLLOW_UP_WAIT_MINUTES = 1
MAX_FOLLOW_UP_ATTEMPTS = 3


def count_sent_follow_ups(db: Any, user_id: str, prospect_id: str) -> int:
    return db.messages.count_documents(
        {
            "user_id": user_id,
            "prospect_id": prospect_id,
            "direction": "outbound",
            "is_follow_up": True,
            "status": {"$in": ["sent", "delivered"]},
        }
    )


def record_activity(
    db: Any,
    user_id: str,
    prospect_id: str,
    activity_type: str,
    details: dict[str, Any],
    campaign_id: Optional[str] = None,
) -> dict[str, Any]:
    doc = {
        "_id": f"act_{uuid.uuid4().hex[:12]}",
        "user_id": user_id,
        "prospect_id": prospect_id,
        "campaign_id": campaign_id,
        "activity_type": activity_type,
        "details": details,
        "created_at": utc_now(),
    }
    db.activities.insert_one(doc)
    save_local_snapshot()
    return doc


def record_inbound_reply(
    db: Any,
    user_id: str,
    prospect: dict[str, Any],
    channel: str,
    content: str,
    campaign_id: Optional[str] = None,
    provider_message_id: Optional[str] = None,
    thread_id: Optional[str] = None,
    subject: Optional[str] = None,
) -> dict[str, Any]:
    now = utc_now()
    suggested_class = classify_reply_text(content)
    msg_doc = {
        "_id": f"msg_{uuid.uuid4().hex[:12]}",
        "user_id": user_id,
        "campaign_id": campaign_id,
        "prospect_id": prospect["_id"],
        "channel": channel,
        "direction": "inbound",
        "subject": subject,
        "content": content,
        "status": "reply_received",
        "classification": suggested_class,
        "classification_source": "ai_suggested",
        "provider_message_id": provider_message_id,
        "thread_id": thread_id,
        "automation_status": "manual_recorded",
        "sent_at": now,
        "delivered_at": now,
        "created_at": now,
        "updated_at": now,
    }
    db.messages.insert_one(msg_doc)

    # Update prospect status based on classification
    preserve_exclusion = prospect.get("excluded") or prospect.get("status") in (
        "excluded",
        "not_interested",
        "converted",
    )
    if not preserve_exclusion and (suggested_class == "interested" or suggested_class == "meeting_requested"):
        db.prospects.update_one(
            {"_id": prospect["_id"]},
            {"$set": {"status": "interested", "updated_at": now}},
        )
    elif not preserve_exclusion and suggested_class == "not_interested":
        db.prospects.update_one(
            {"_id": prospect["_id"]},
            {"$set": {"status": "not_interested", "updated_at": now}},
        )
    elif suggested_class == "unsubscribed":
        db.prospects.update_one(
            {"_id": prospect["_id"]},
            {"$set": {"status": "excluded", "excluded": True, "updated_at": now}},
        )
        business = db.businesses.find_one({"_id": prospect["business_id"]})
        if business:
            target = get_prospect_target_contact(db, business, channel)
            if target:
                add_suppression(db, user_id, channel, target, reason="Recipient opted out via reply")

    if campaign_id:
        db.campaign_prospects.update_one(
            {"campaign_id": campaign_id, "prospect_id": prospect["_id"]},
            {"$set": {"status": "reply_received", "updated_at": now}},
        )

    record_activity(
        db,
        user_id=user_id,
        prospect_id=prospect["_id"],
        campaign_id=campaign_id,
        activity_type="reply_received",
        details={
            "message_id": msg_doc["_id"],
            "channel": channel,
            "suggested_classification": suggested_class,
        },
    )
    save_local_snapshot()
    return msg_doc


def compute_follow_ups_due(db: Any, user_id: str) -> list[dict[str, Any]]:
    now = utc_now()

    prospects = list(db.prospects.find({"user_id": user_id, "excluded": {"$ne": True}}))
    due_items: list[dict[str, Any]] = []

    for prospect in prospects:
        if prospect.get("status") in ("not_interested", "converted", "excluded"):
            continue
        snoozed_until = prospect.get("follow_up_snoozed_until")

        msgs = list(db.messages.find({"user_id": user_id, "prospect_id": prospect["_id"]}))
        outbound_sent = [
            message for message in msgs
            if message.get("direction") == "outbound"
            and message.get("status") in ("sent", "delivered")
            and (message.get("sent_at") or message.get("created_at"))
        ]
        if not outbound_sent:
            continue

        last_outbound = max(
            outbound_sent,
            key=lambda message: ensure_utc(message.get("sent_at") or message.get("created_at")),
        )
        if prospect.get("follow_up_cancelled_for_message_id") == last_outbound["_id"]:
            continue
        sent_at_value = last_outbound.get("sent_at") or last_outbound.get("created_at")
        if not sent_at_value:
            continue
        sent_at = ensure_utc(sent_at_value)
        has_reply_after_last_send = any(
            message.get("direction") == "inbound"
            and (message.get("created_at") or message.get("sent_at"))
            and ensure_utc(message.get("created_at") or message.get("sent_at")) > sent_at
            for message in msgs
        )
        if has_reply_after_last_send:
            continue

        follow_up_count = count_sent_follow_ups(db, user_id, prospect["_id"])
        is_exhausted = follow_up_count >= MAX_FOLLOW_UP_ATTEMPTS
        if is_exhausted and prospect.get("follow_up_exhausted_dismissed"):
            continue
        if not is_exhausted and snoozed_until and ensure_utc(snoozed_until) > now:
            continue

        due_at = sent_at + timedelta(minutes=FOLLOW_UP_WAIT_MINUTES)
        is_due = now >= due_at and not is_exhausted
        biz = db.businesses.find_one({"_id": prospect["business_id"]})
        pending_follow_up = db.messages.find_one(
            {
                "user_id": user_id,
                "prospect_id": prospect["_id"],
                "is_follow_up": True,
                "status": {"$in": ["draft", "awaiting_approval", "approved"]},
            }
        )
        due_items.append(
            {
                "prospect_id": prospect["_id"],
                "business_id": prospect["business_id"],
                "business_name": biz.get("name") if biz else "Unknown",
                "campaign_id": last_outbound.get("campaign_id"),
                "channel": last_outbound.get("channel", "email"),
                "target_contact": get_prospect_target_contact(
                    db, biz or {}, last_outbound.get("channel", "email")
                ),
                "last_sent_message_id": last_outbound["_id"],
                "last_sent_message": {
                    "subject": last_outbound.get("subject"),
                    "content": last_outbound.get("content", ""),
                    "sent_at": sent_at,
                },
                "last_sent_at": sent_at,
                "due_at": due_at,
                "wait_minutes": FOLLOW_UP_WAIT_MINUTES,
                "follow_up_count": follow_up_count,
                "is_due": is_due,
                "is_exhausted": is_exhausted,
                "status": (
                    "no_response_after_max_follow_ups"
                    if is_exhausted
                    else "no_response_follow_up_due"
                    if is_due
                    else "waiting_for_reply"
                ),
                "pending_draft_id": pending_follow_up["_id"] if pending_follow_up else None,
            }
        )

    return due_items


def build_analytics_overview(db: Any, user_id: str) -> dict[str, Any]:
    searches = list(db.saved_searches.find({"user_id": user_id}))
    discovered_ids: set[str] = set()
    for s in searches:
        for bid in s.get("result_business_ids", []):
            discovered_ids.add(bid)

    prospects = list(db.prospects.find({"user_id": user_id}))
    messages = list(db.messages.find({"user_id": user_id}))
    campaigns = list(db.campaigns.find({"user_id": user_id}))
    suppressed = db.suppression_list.count_documents({"user_id": user_id})

    outbound = [m for m in messages if m.get("direction") == "outbound"]
    inbound = [m for m in messages if m.get("direction") == "inbound"]

    sent_count = sum(1 for m in outbound if m.get("status") in ("sent", "delivered", "bounced"))
    delivered_count = sum(1 for m in outbound if m.get("status") == "delivered")
    failed_count = sum(1 for m in outbound if m.get("status") == "failed")
    bounced_count = sum(1 for m in outbound if m.get("status") == "bounced")
    awaiting_approval_count = sum(1 for m in outbound if m.get("status") in ("draft", "awaiting_approval"))
    follow_ups_sent = sum(1 for m in outbound if m.get("is_follow_up") and m.get("status") in ("sent", "delivered"))

    interested_count = sum(
        1 for p in prospects if p.get("status") == "interested"
    )
    converted_count = sum(
        1 for p in prospects if p.get("status") == "converted"
    )

    campaign_breakdown = []
    for camp in campaigns:
        c_msgs = [m for m in outbound if m.get("campaign_id") == camp["_id"]]
        c_replies = [m for m in inbound if m.get("campaign_id") == camp["_id"]]
        campaign_breakdown.append(
            {
                "campaign_id": camp["_id"],
                "name": camp["name"],
                "channel": camp["channel"],
                "sent": sum(1 for m in c_msgs if m.get("status") in ("sent", "delivered", "bounced")),
                "delivered": sum(1 for m in c_msgs if m.get("status") == "delivered"),
                "failed": sum(1 for m in c_msgs if m.get("status") == "failed"),
                "replies": len(c_replies),
            }
        )

    classifications = Counter(m.get("classification", "neutral") for m in inbound)
    today = utc_now().date()
    activity_trend = []
    for offset in range(13, -1, -1):
        day = today - timedelta(days=offset)
        day_messages = [
            m for m in messages
            if m.get("created_at") and ensure_utc(m["created_at"]).date() == day
        ]
        activity_trend.append(
            {
                "date": day.isoformat(),
                "sent": sum(1 for m in day_messages if m.get("direction") == "outbound" and m.get("status") in ("sent", "delivered", "bounced")),
                "replies": sum(1 for m in day_messages if m.get("direction") == "inbound"),
            }
        )

    return {
        "metrics": {
            "businesses_discovered": len(discovered_ids),
            "prospects_saved": len(prospects),
            "awaiting_approval": awaiting_approval_count,
            "messages_sent": sent_count,
            "messages_delivered": delivered_count,
            "messages_failed": failed_count,
            "messages_bounced": bounced_count,
            "replies_received": len(inbound),
            "interested_prospects": interested_count,
            "follow_ups_sent": follow_ups_sent,
            "converted_clients": converted_count,
            "suppressed_contacts": suppressed,
        },
        "campaign_breakdown": campaign_breakdown,
        "reply_classifications": [
            {"classification": label.replace("_", " ").title(), "count": count}
            for label, count in classifications.most_common()
        ],
        "activity_trend": activity_trend,
        "measurement_notes": [
            "All counts reflect recorded system and provider webhook events only.",
            "Sent does not guarantee delivery; delivered counts update only when provider delivery events arrive.",
            "Email, WhatsApp, and Instagram are opened as user-controlled manual drafts; replies must be entered into Inbox manually.",
            "Open and read rates are intentionally omitted because email/channel tracking pixels are not reliably supported.",
        ],
    }
