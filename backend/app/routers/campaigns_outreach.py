import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db, save_local_snapshot
from app.schemas import (
    CampaignAddProspectsRequest,
    CampaignCreateRequest,
    OutreachDraftRequest,
    OutreachSendRequest,
    OutreachUpdateDraftRequest,
)
from app.security import get_current_user, utc_now
from app.services.ai_service import generate_outreach_draft
from app.services.outreach_service import check_outreach_eligibility, execute_send_message
from app.services.tracking_service import record_activity

router = APIRouter(tags=["Campaigns & Outreach"])


@router.get("/api/campaigns")
def list_campaigns(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    campaigns = list(db.campaigns.find({"user_id": user_id}).sort("created_at", -1))
    enriched = []
    for camp in campaigns:
        cid = camp["_id"]
        prospect_count = db.campaign_prospects.count_documents({"campaign_id": cid, "user_id": user_id})
        msgs = list(db.messages.find({"user_id": user_id, "campaign_id": cid}))
        enriched.append(
            {
                **camp,
                "id": cid,
                "prospect_count": prospect_count,
                "sent_count": sum(1 for m in msgs if m.get("direction") == "outbound" and m.get("status") in ("sent", "delivered")),
                "reply_count": sum(1 for m in msgs if m.get("direction") == "inbound"),
                "awaiting_approval_count": sum(
                    1 for m in msgs if m.get("direction") == "outbound" and m.get("status") in ("draft", "awaiting_approval")
                ),
            }
        )
    return {"campaigns": enriched}


@router.post("/api/campaigns", status_code=status.HTTP_201_CREATED)
def create_campaign(
    payload: CampaignCreateRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    now = utc_now()
    campaign_id = f"camp_{uuid.uuid4().hex[:12]}"
    doc = {
        "_id": campaign_id,
        "user_id": user_id,
        "name": payload.name.strip(),
        "channel": payload.channel,
        "status": "active",
        "offer_summary": payload.offer_summary.strip(),
        "follow_up_wait_days": payload.follow_up_wait_days,
        "created_at": now,
        "updated_at": now,
    }
    db.campaigns.insert_one(doc)

    added = 0
    for pid in dict.fromkeys(payload.prospect_ids):
        prospect = db.prospects.find_one({"_id": pid, "user_id": user_id})
        if prospect:
            db.campaign_prospects.update_one(
                {"campaign_id": campaign_id, "prospect_id": pid},
                {
                    "$setOnInsert": {
                        "_id": f"cp_{uuid.uuid4().hex[:12]}",
                        "user_id": user_id,
                        "campaign_id": campaign_id,
                        "prospect_id": pid,
                        "status": "added",
                        "added_at": now,
                    }
                },
                upsert=True,
            )
            added += 1

    save_local_snapshot()
    return {"campaign": {**doc, "id": campaign_id, "prospect_count": added}}


@router.get("/api/campaigns/{campaign_id}")
def get_campaign_detail(
    campaign_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    camp = db.campaigns.find_one({"_id": campaign_id, "user_id": user_id})
    if not camp:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found")

    links = list(db.campaign_prospects.find({"campaign_id": campaign_id, "user_id": user_id}))
    prospects = []
    for link in links:
        pros = db.prospects.find_one({"_id": link["prospect_id"], "user_id": user_id})
        if not pros:
            continue
        biz = db.businesses.find_one({"_id": pros["business_id"]})
        ok, reasons, target = (
            check_outreach_eligibility(db, user_id, pros, biz, camp["channel"], campaign_id)
            if biz
            else (False, ["Missing business"], None)
        )
        prospects.append(
            {
                "id": pros["_id"],
                "prospect_status": pros.get("status"),
                "campaign_status": link.get("status"),
                "business": {**biz, "id": biz["_id"]} if biz else None,
                "eligible": ok,
                "eligibility_reasons": reasons,
                "target_contact": target,
            }
        )

    messages = list(db.messages.find({"user_id": user_id, "campaign_id": campaign_id}).sort("created_at", -1))
    for m in messages:
        m["id"] = m["_id"]

    return {
        "campaign": {**camp, "id": camp["_id"]},
        "prospects": prospects,
        "messages": messages,
    }


@router.delete("/api/campaigns/{campaign_id}")
def delete_campaign(
    campaign_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    user_id = current_user["_id"]
    campaign = db.campaigns.find_one({"_id": campaign_id, "user_id": user_id})
    if not campaign:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found")

    db.campaign_prospects.delete_many({"campaign_id": campaign_id, "user_id": user_id})
    db.messages.update_many(
        {"campaign_id": campaign_id, "user_id": user_id},
        {"$set": {"campaign_id": None}},
    )
    db.activities.update_many(
        {"campaign_id": campaign_id, "user_id": user_id},
        {"$set": {"campaign_id": None}},
    )
    db.campaigns.delete_one({"_id": campaign_id, "user_id": user_id})
    save_local_snapshot()
    return {"status": "deleted", "campaign_id": campaign_id}


@router.post("/api/campaigns/{campaign_id}/prospects")
def add_prospects_to_campaign(
    campaign_id: str,
    payload: CampaignAddProspectsRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    camp = db.campaigns.find_one({"_id": campaign_id, "user_id": user_id})
    if not camp:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found")

    now = utc_now()
    added_ids: list[str] = []
    for pid in dict.fromkeys(payload.prospect_ids):
        pros = db.prospects.find_one({"_id": pid, "user_id": user_id})
        if not pros:
            continue
        db.campaign_prospects.update_one(
            {"campaign_id": campaign_id, "prospect_id": pid},
            {
                "$setOnInsert": {
                    "_id": f"cp_{uuid.uuid4().hex[:12]}",
                    "user_id": user_id,
                    "campaign_id": campaign_id,
                    "prospect_id": pid,
                    "status": "added",
                    "added_at": now,
                }
            },
            upsert=True,
        )
        added_ids.append(pid)
    save_local_snapshot()
    return {"campaign_id": campaign_id, "added_prospect_ids": added_ids}


@router.delete("/api/campaigns/{campaign_id}/prospects/{prospect_id}")
def remove_prospect_from_campaign(
    campaign_id: str,
    prospect_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    user_id = current_user["_id"]
    campaign = db.campaigns.find_one({"_id": campaign_id, "user_id": user_id})
    if not campaign:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found")

    membership = db.campaign_prospects.find_one(
        {"campaign_id": campaign_id, "prospect_id": prospect_id, "user_id": user_id}
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business is not in this campaign")

    db.campaign_prospects.delete_one({"_id": membership["_id"], "user_id": user_id})
    db.messages.update_many(
        {"campaign_id": campaign_id, "prospect_id": prospect_id, "user_id": user_id},
        {"$set": {"campaign_id": None}},
    )
    db.activities.update_many(
        {"campaign_id": campaign_id, "prospect_id": prospect_id, "user_id": user_id},
        {"$set": {"campaign_id": None}},
    )
    save_local_snapshot()
    return {"status": "removed", "campaign_id": campaign_id, "prospect_id": prospect_id}


@router.post("/api/outreach/draft", status_code=status.HTTP_201_CREATED)
async def create_outreach_draft(
    payload: OutreachDraftRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": payload.prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    business = db.businesses.find_one({"_id": prospect["business_id"]})
    if not business:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business record not found")

    campaign = None
    if payload.campaign_id:
        campaign = db.campaigns.find_one({"_id": payload.campaign_id, "user_id": user_id})
        if not campaign:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found")
        membership = db.campaign_prospects.find_one(
            {
                "campaign_id": payload.campaign_id,
                "prospect_id": prospect["_id"],
                "user_id": user_id,
            }
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Add this business to the campaign before drafting outreach.",
            )
        db.campaign_prospects.update_one(
            {"campaign_id": payload.campaign_id, "prospect_id": prospect["_id"], "user_id": user_id},
            {"$set": {"status": "drafted", "updated_at": utc_now()}},
        )

    contacts = list(db.contact_points.find({"business_id": business["_id"]}))
    user_settings = current_user.get("settings") or {}
    offer = payload.offer_summary or (campaign.get("offer_summary") if campaign else "") or user_settings.get("service_offer", "")
    ai_enabled = payload.use_ai and user_settings.get("ai_provider", "huggingface") == "huggingface"

    draft = await generate_outreach_draft(
        business=business,
        contact_points=contacts,
        sender_name=current_user["name"],
        sender_company=user_settings.get("company_name", ""),
        offer_summary=offer,
        channel=payload.channel,
        tone=payload.tone,
        use_ai=ai_enabled,
    )

    eligible, reasons, target = check_outreach_eligibility(
        db,
        user_id=user_id,
        prospect=prospect,
        business=business,
        channel=payload.channel,
        campaign_id=payload.campaign_id,
    )

    now = utc_now()
    msg_id = f"msg_{uuid.uuid4().hex[:12]}"
    msg_doc = {
        "_id": msg_id,
        "user_id": user_id,
        "campaign_id": payload.campaign_id,
        "prospect_id": prospect["_id"],
        "channel": payload.channel,
        "direction": "outbound",
        "subject": draft["subject"] if payload.channel == "email" else None,
        "content": draft["content"],
        "generator": draft["generator"],
        "status": "awaiting_approval",
        "is_follow_up": False,
        "provider_message_id": None,
        "idempotency_key": f"idem_{uuid.uuid4().hex[:16]}",
        "sent_at": None,
        "delivered_at": None,
        "created_at": now,
        "updated_at": now,
    }
    db.messages.insert_one(msg_doc)
    record_activity(
        db,
        user_id=user_id,
        prospect_id=prospect["_id"],
        campaign_id=payload.campaign_id,
        activity_type="message_drafted",
        details={"message_id": msg_id, "channel": payload.channel, "generator": draft["generator"]},
    )
    save_local_snapshot()

    return {
        "message": {**msg_doc, "id": msg_id},
        "eligibility": {"eligible": eligible, "reasons": reasons, "target_contact": target},
    }


@router.patch("/api/outreach/{message_id}")
def edit_outreach_draft(
    message_id: str,
    payload: OutreachUpdateDraftRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    msg = db.messages.find_one({"_id": message_id, "user_id": user_id})
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")
    if msg.get("status") in ("sent", "delivered"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot edit an already sent message.")

    updates: dict[str, Any] = {
        "content": payload.content.strip(),
        "status": "awaiting_approval",  # Re-require approval after edits
        "updated_at": utc_now(),
    }
    if payload.subject is not None:
        updates["subject"] = payload.subject.strip()
    db.messages.update_one({"_id": message_id}, {"$set": updates})
    save_local_snapshot()
    updated = db.messages.find_one({"_id": message_id})
    return {"message": {**updated, "id": updated["_id"]}}


@router.post("/api/outreach/{message_id}/approve")
def approve_outreach_message(
    message_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    msg = db.messages.find_one({"_id": message_id, "user_id": user_id})
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")
    if msg.get("direction") != "outbound":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only outbound messages can be approved.")
    if msg.get("status") in ("sent", "delivered"):
        return {"message": {**msg, "id": msg["_id"]}}

    now = utc_now()
    db.messages.update_one(
        {"_id": message_id},
        {"$set": {"status": "approved", "approved_at": now, "updated_at": now}},
    )
    record_activity(
        db,
        user_id=user_id,
        prospect_id=msg["prospect_id"],
        campaign_id=msg.get("campaign_id"),
        activity_type="message_approved",
        details={"message_id": message_id, "channel": msg["channel"]},
    )
    save_local_snapshot()
    updated = db.messages.find_one({"_id": message_id})
    return {"message": {**updated, "id": updated["_id"]}}


@router.post("/api/outreach/{message_id}/send")
async def send_outreach_message(
    message_id: str,
    payload: OutreachSendRequest = OutreachSendRequest(),
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    msg = db.messages.find_one({"_id": message_id, "user_id": current_user["_id"]})
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")

    sent_msg = await execute_send_message(
        db,
        user=current_user,
        message_doc=msg,
        idempotency_key=payload.idempotency_key or msg.get("idempotency_key"),
    )
    return {"message": {**sent_msg, "id": sent_msg["_id"]}}
