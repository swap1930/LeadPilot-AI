import uuid
from datetime import timedelta
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db, save_local_snapshot
from app.schemas import (
    FollowUpActionRequest,
    FollowUpDraftRequest,
    InboxConversationDeleteRequest,
    InboundReplyRecordRequest,
    MessageClassificationRequest,
)
from app.security import get_current_user, utc_now
from app.services.ai_service import generate_follow_up_draft
from app.services.outreach_service import get_prospect_target_contact
from app.services.tracking_service import (
    MAX_FOLLOW_UP_ATTEMPTS,
    build_analytics_overview,
    compute_follow_ups_due,
    count_sent_follow_ups,
    record_activity,
    record_inbound_reply,
)

router = APIRouter(tags=["Tracking, Inbox, Follow-ups & Analytics"])


@router.get("/api/inbox")
def get_inbox(
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    query: dict[str, Any] = {
        "user_id": user_id,
        "$or": [
            {"direction": "inbound"},
            {"direction": "outbound", "status": {"$in": ["sent", "delivered"]}},
        ],
    }
    messages = list(db.messages.find(query).sort("created_at", -1).limit(150))
    prospect_cache: dict[str, Any] = {}
    biz_cache: dict[str, Any] = {}
    enriched = []

    for msg in messages:
        pid = msg["prospect_id"]
        if pid not in prospect_cache:
            prospect_cache[pid] = db.prospects.find_one({"_id": pid, "user_id": user_id})
        pros = prospect_cache[pid]
        biz_name = "Unknown Business"
        if pros:
            bid = pros["business_id"]
            if bid not in biz_cache:
                biz_cache[bid] = db.businesses.find_one({"_id": bid})
            if biz_cache[bid]:
                biz_name = biz_cache[bid].get("name", biz_name)
        enriched.append(
            {
                **msg,
                "id": msg["_id"],
                "business_name": biz_name,
                "prospect_status": pros.get("status") if pros else None,
            }
        )
    return {"messages": enriched}


@router.post("/api/inbox/record-reply", status_code=status.HTTP_201_CREATED)
def record_manual_reply(
    payload: InboundReplyRecordRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": payload.prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    latest_outbound = db.messages.find_one(
        {
            "user_id": user_id,
            "prospect_id": payload.prospect_id,
            "channel": payload.channel,
            "direction": "outbound",
            "status": {"$in": ["sent", "delivered"]},
        },
        sort=[("created_at", -1)],
    )
    msg = record_inbound_reply(
        db,
        user_id=user_id,
        prospect=prospect,
        channel=payload.channel,
        content=payload.content.strip(),
        campaign_id=payload.campaign_id or (latest_outbound or {}).get("campaign_id"),
        thread_id=(latest_outbound or {}).get("thread_id"),
        subject=(latest_outbound or {}).get("subject"),
    )
    return {"message": {**msg, "id": msg["_id"]}}


@router.delete("/api/messages/{message_id}")
def delete_message(
    message_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    message = db.messages.find_one({"_id": message_id, "user_id": current_user["_id"]})
    if not message:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")

    db.messages.delete_one({"_id": message_id, "user_id": current_user["_id"]})
    save_local_snapshot()
    return {"status": "deleted", "message_id": message_id}


@router.delete("/api/inbox/conversations")
def delete_inbox_conversation(
    payload: InboxConversationDeleteRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    query: dict[str, Any] = {
        "user_id": current_user["_id"],
        "prospect_id": payload.prospect_id,
        "channel": payload.channel,
        "$and": [
            {
                "$or": [
                    {"direction": "inbound"},
                    {"direction": "outbound", "status": {"$in": ["sent", "delivered"]}},
                ]
            },
            (
                {"thread_id": payload.thread_id}
                if payload.thread_id
                else {
                    "$or": [
                        {"thread_id": None},
                        {"thread_id": ""},
                    ]
                }
            ),
        ],
    }
    result = db.messages.delete_many(query)
    if result.deleted_count == 0:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found")

    save_local_snapshot()
    return {
        "status": "deleted",
        "prospect_id": payload.prospect_id,
        "channel": payload.channel,
        "deleted_count": result.deleted_count,
    }


@router.patch("/api/messages/{message_id}/classification")
def update_message_classification(
    message_id: str,
    payload: MessageClassificationRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    msg = db.messages.find_one({"_id": message_id, "user_id": user_id})
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")

    now = utc_now()
    db.messages.update_one(
        {"_id": message_id},
        {
            "$set": {
                "classification": payload.classification,
                "classification_source": "user_manual",
                "classification_notes": payload.notes,
                "updated_at": now,
            }
        },
    )

    prospect_status_map = {
        "interested": "interested",
        "meeting_requested": "interested",
        "not_interested": "not_interested",
        "converted": "converted",
        "unsubscribed": "excluded",
    }
    if payload.classification in prospect_status_map:
        new_p_status = prospect_status_map[payload.classification]
        db.prospects.update_one(
            {"_id": msg["prospect_id"], "user_id": user_id},
            {
                "$set": {
                    "status": new_p_status,
                    "excluded": new_p_status == "excluded",
                    "updated_at": now,
                }
            },
        )

    record_activity(
        db,
        user_id=user_id,
        prospect_id=msg["prospect_id"],
        campaign_id=msg.get("campaign_id"),
        activity_type="classification_updated",
        details={"message_id": message_id, "classification": payload.classification, "notes": payload.notes},
    )
    save_local_snapshot()
    updated = db.messages.find_one({"_id": message_id})
    return {"message": {**updated, "id": updated["_id"]}}


@router.get("/api/analytics/overview")
def get_analytics_overview(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    return build_analytics_overview(db, current_user["_id"])


@router.get("/api/follow-ups")
def list_follow_ups(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    follow_up_items = compute_follow_ups_due(db, user_id)
    due_items = [item for item in follow_up_items if not item["is_exhausted"]]
    exhausted_items = [item for item in follow_up_items if item["is_exhausted"]]
    drafts = list(
        db.messages.find(
            {
                "user_id": user_id,
                "is_follow_up": True,
                "status": {"$in": ["draft", "awaiting_approval", "approved"]},
            }
        ).sort("created_at", -1)
    )
    for d in drafts:
        d["id"] = d["_id"]
        prospect = db.prospects.find_one({"_id": d["prospect_id"], "user_id": user_id})
        business = db.businesses.find_one({"_id": prospect["business_id"]}) if prospect else None
        d["business_name"] = business.get("name", "Unknown Business") if business else "Unknown Business"
        d["target_contact"] = get_prospect_target_contact(db, business or {}, d.get("channel", "email"))
    return {
        "due_follow_ups": due_items,
        "exhausted_follow_ups": exhausted_items,
        "pending_drafts": drafts,
    }


@router.post("/api/follow-ups/draft", status_code=status.HTTP_201_CREATED)
async def create_follow_up_draft(
    payload: FollowUpDraftRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": payload.prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    business = db.businesses.find_one({"_id": prospect["business_id"]})
    if not business:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business not found")
    due_item = next(
        (item for item in compute_follow_ups_due(db, user_id) if item["prospect_id"] == prospect["_id"]),
        None,
    )
    if not due_item or not due_item["is_due"] or due_item["is_exhausted"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This prospect is still within the reply waiting period or has already replied.",
        )
    if due_item["pending_draft_id"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A follow-up draft is already awaiting review for this prospect.",
        )

    settings = current_user.get("settings") or {}
    draft = await generate_follow_up_draft(
        business=business,
        sender_name=current_user["name"],
        sender_company=settings.get("company_name", ""),
        context_note=payload.context_note or "",
    )
    now = utc_now()
    msg_id = f"msg_{uuid.uuid4().hex[:12]}"
    msg_doc = {
        "_id": msg_id,
        "user_id": user_id,
        "campaign_id": due_item["campaign_id"],
        "prospect_id": prospect["_id"],
        "channel": due_item["channel"],
        "direction": "outbound",
        "subject": draft["subject"],
        "content": draft["content"],
        "generator": draft["generator"],
        "status": "awaiting_approval",
        "is_follow_up": True,
        "idempotency_key": f"idem_fu_{uuid.uuid4().hex[:14]}",
        "created_at": now,
        "updated_at": now,
    }
    db.messages.insert_one(msg_doc)
    save_local_snapshot()
    return {"follow_up": {**msg_doc, "id": msg_id}}


@router.post("/api/follow-ups/{follow_up_id}/approve")
def approve_follow_up(
    follow_up_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    msg = db.messages.find_one({"_id": follow_up_id, "user_id": current_user["_id"], "is_follow_up": True})
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Follow-up draft not found")
    if count_sent_follow_ups(db, current_user["_id"], msg["prospect_id"]) >= MAX_FOLLOW_UP_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This prospect has reached the maximum of three sent follow-ups.",
        )
    now = utc_now()
    db.messages.update_one(
        {"_id": follow_up_id},
        {"$set": {"status": "approved", "approved_at": now, "updated_at": now}},
    )
    save_local_snapshot()
    updated = db.messages.find_one({"_id": follow_up_id})
    return {"follow_up": {**updated, "id": updated["_id"]}}


@router.delete("/api/follow-ups/drafts/{follow_up_id}")
def cancel_follow_up_draft(
    follow_up_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    result = db.messages.delete_one(
        {
            "_id": follow_up_id,
            "user_id": current_user["_id"],
            "is_follow_up": True,
            "status": {"$in": ["draft", "awaiting_approval", "approved"]},
        }
    )
    if result.deleted_count == 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Pending follow-up draft not found",
        )
    save_local_snapshot()
    return {"status": "cancelled", "follow_up_id": follow_up_id}


@router.post("/api/follow-ups/{prospect_id}/cancel")
def cancel_waiting_follow_up(
    prospect_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    due_item = next(
        (item for item in compute_follow_ups_due(db, user_id) if item["prospect_id"] == prospect_id),
        None,
    )
    if not due_item or due_item["is_exhausted"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This prospect has no active waiting follow-up to cancel.",
        )
    if due_item["pending_draft_id"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cancel the pending follow-up draft first.",
        )

    latest_outbound = db.messages.find_one(
        {
            "_id": due_item["last_sent_message_id"],
            "user_id": user_id,
            "prospect_id": prospect_id,
            "direction": "outbound",
            "status": {"$in": ["sent", "delivered"]},
        }
    )
    if not latest_outbound:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Latest sent message not found",
        )

    db.prospects.update_one(
        {"_id": prospect_id, "user_id": user_id},
        {
            "$set": {
                "follow_up_cancelled_for_message_id": latest_outbound["_id"],
                "updated_at": utc_now(),
            }
        },
    )
    save_local_snapshot()
    return {"prospect_id": prospect_id, "status": "cancelled"}


@router.post("/api/follow-ups/{prospect_id}/snooze")
def snooze_follow_up(
    prospect_id: str,
    payload: FollowUpActionRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": current_user["_id"]})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    days = payload.snooze_days or 3
    until = utc_now() + timedelta(days=days)
    db.prospects.update_one(
        {"_id": prospect_id},
        {"$set": {"follow_up_snoozed_until": until, "updated_at": utc_now()}},
    )
    save_local_snapshot()
    return {"prospect_id": prospect_id, "snoozed_until": until}


@router.post("/api/follow-ups/{prospect_id}/dismiss-exhausted")
def dismiss_exhausted_follow_up(
    prospect_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    if count_sent_follow_ups(db, user_id, prospect_id) < MAX_FOLLOW_UP_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only prospects with three sent follow-ups can be dismissed from this section.",
        )
    db.prospects.update_one(
        {"_id": prospect_id, "user_id": user_id},
        {"$set": {"follow_up_exhausted_dismissed": True, "updated_at": utc_now()}},
    )
    save_local_snapshot()
    return {"prospect_id": prospect_id, "status": "dismissed"}
