import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db, save_local_snapshot
from app.schemas import ProspectCreateRequest, ProspectExcludeRequest, ProspectUpdateRequest
from app.security import get_current_user, utc_now
from app.services.discovery_service import attach_contact_summary
from app.services.outreach_service import add_suppression, check_outreach_eligibility, get_prospect_target_contact
from app.services.tracking_service import record_activity

router = APIRouter(tags=["Prospects"])


def _hydrate_prospect(db: Any, user_id: str, prospect: dict[str, Any]) -> dict[str, Any]:
    biz = db.businesses.find_one({"_id": prospect["business_id"]})
    biz_data = attach_contact_summary(db, biz, user_id) if biz else None
    eligibility: dict[str, Any] = {}
    if biz:
        for ch in ("email", "whatsapp", "instagram"):
            ok, reasons, target = check_outreach_eligibility(db, user_id, prospect, biz, ch)
            eligibility[ch] = {"eligible": ok, "reasons": reasons, "target": target}
    return {
        **prospect,
        "id": prospect["_id"],
        "business": biz_data,
        "channel_eligibility": eligibility,
    }


@router.get("/api/prospects")
def list_prospects(
    status_filter: Optional[str] = None,
    q: Optional[str] = None,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    query: dict[str, Any] = {"user_id": current_user["_id"]}
    if status_filter and status_filter != "all":
        query["status"] = status_filter
    prospects = list(db.prospects.find(query).sort("updated_at", -1))
    hydrated = [_hydrate_prospect(db, current_user["_id"], p) for p in prospects]
    if q:
        q_low = q.strip().lower()
        hydrated = [
            p
            for p in hydrated
            if q_low in ((p.get("business") or {}).get("name") or "").lower()
            or q_low in ((p.get("business") or {}).get("category") or "").lower()
            or q_low in (p.get("notes") or "").lower()
            or any(q_low in t.lower() for t in p.get("tags", []))
        ]
    return {"prospects": hydrated, "total": len(hydrated)}


@router.post("/api/prospects", status_code=status.HTTP_201_CREATED)
def save_prospect(
    payload: ProspectCreateRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    biz = db.businesses.find_one({"_id": payload.business_id})
    if not biz:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business not found")

    existing = db.prospects.find_one({"user_id": user_id, "business_id": payload.business_id})
    if existing:
        return {"prospect": _hydrate_prospect(db, user_id, existing), "already_saved": True}

    now = utc_now()
    prospect_id = f"pros_{uuid.uuid4().hex[:12]}"
    doc = {
        "_id": prospect_id,
        "user_id": user_id,
        "business_id": payload.business_id,
        "status": "new",
        "tags": [t.strip() for t in payload.tags if t.strip()],
        "notes": payload.notes.strip(),
        "relevance_score": payload.relevance_score,
        "excluded": False,
        "created_at": now,
        "updated_at": now,
    }
    db.prospects.insert_one(doc)
    record_activity(
        db,
        user_id=user_id,
        prospect_id=prospect_id,
        activity_type="prospect_saved",
        details={"business_name": biz["name"]},
    )
    save_local_snapshot()
    return {"prospect": _hydrate_prospect(db, user_id, doc), "already_saved": False}


@router.get("/api/prospects/{prospect_id}")
def get_prospect(
    prospect_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": current_user["_id"]})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    return {"prospect": _hydrate_prospect(db, current_user["_id"], prospect)}


@router.patch("/api/prospects/{prospect_id}")
def update_prospect(
    prospect_id: str,
    payload: ProspectUpdateRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    updates: dict[str, Any] = {"updated_at": utc_now()}
    if payload.status is not None:
        updates["status"] = payload.status
        updates["excluded"] = payload.status == "excluded"
    if payload.tags is not None:
        updates["tags"] = [t.strip() for t in payload.tags if t.strip()]
    if payload.notes is not None:
        updates["notes"] = payload.notes.strip()
    if payload.relevance_score is not None:
        updates["relevance_score"] = payload.relevance_score

    db.prospects.update_one({"_id": prospect_id}, {"$set": updates})
    record_activity(
        db,
        user_id=user_id,
        prospect_id=prospect_id,
        activity_type="prospect_updated",
        details={k: v for k, v in updates.items() if k != "updated_at"},
    )
    save_local_snapshot()
    updated = db.prospects.find_one({"_id": prospect_id})
    return {"prospect": _hydrate_prospect(db, user_id, updated)}


@router.delete("/api/prospects/{prospect_id}")
def delete_prospect(
    prospect_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    res = db.prospects.delete_one({"_id": prospect_id, "user_id": current_user["_id"]})
    if res.deleted_count == 0:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")
    db.campaign_prospects.delete_many({"prospect_id": prospect_id, "user_id": current_user["_id"]})
    save_local_snapshot()
    return {"status": "deleted", "prospect_id": prospect_id}


@router.post("/api/prospects/{prospect_id}/exclude")
def exclude_prospect(
    prospect_id: str,
    payload: ProspectExcludeRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    db.prospects.update_one(
        {"_id": prospect_id},
        {"$set": {"status": "excluded", "excluded": True, "updated_at": utc_now()}},
    )
    biz = db.businesses.find_one({"_id": prospect["business_id"]})
    channels = [payload.channel] if payload.channel else ["email", "whatsapp", "instagram"]
    if biz:
        for ch in channels:
            target = get_prospect_target_contact(db, biz, ch)
            if target:
                add_suppression(db, user_id, ch, target, reason=payload.reason)

    record_activity(
        db,
        user_id=user_id,
        prospect_id=prospect_id,
        activity_type="prospect_excluded",
        details={"reason": payload.reason, "channels": channels},
    )
    save_local_snapshot()
    updated = db.prospects.find_one({"_id": prospect_id})
    return {"prospect": _hydrate_prospect(db, user_id, updated)}


@router.get("/api/prospects/{prospect_id}/timeline")
def get_prospect_timeline(
    prospect_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]
    prospect = db.prospects.find_one({"_id": prospect_id, "user_id": user_id})
    if not prospect:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Prospect not found")

    activities = list(db.activities.find({"user_id": user_id, "prospect_id": prospect_id}).sort("created_at", -1))
    for act in activities:
        act["id"] = act["_id"]
    messages = list(db.messages.find({"user_id": user_id, "prospect_id": prospect_id}).sort("created_at", -1))
    for msg in messages:
        msg["id"] = msg["_id"]
    return {"prospect_id": prospect_id, "activities": activities, "messages": messages}
