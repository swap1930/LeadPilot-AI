import json
import logging
import uuid
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from app.db import get_db, save_local_snapshot
from app.schemas import BusinessSearchRequest, ContactCorrectionRequest
from app.security import get_current_user, utc_now
from app.services.ai_service import generate_business_research_summary
from app.services.discovery_service import (
    _upsert_contact_point,
    apply_search_filters,
    attach_contact_summary,
    deduplicate_normalized_businesses,
    geocode_location,
    normalize_overpass_element,
    query_overpass_businesses,
    stream_overpass_businesses,
    upsert_business_and_contacts,
)
from app.services.enrichment_service import enrich_business_record

logger = logging.getLogger(__name__)

router = APIRouter(tags=["Business Discovery"])


async def _resolve_search_location(payload: BusinessSearchRequest) -> tuple[float, float, str, str]:
    lat = payload.latitude
    lon = payload.longitude
    resolved_location = payload.location.strip() if payload.location else ""
    fallback_city = resolved_location

    if lat is None or lon is None:
        if not resolved_location:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please enter a city/area or use Nearby coordinates.",
            )
        try:
            geo = await geocode_location(resolved_location)
            lat = geo["lat"]
            lon = geo["lon"]
            fallback_city = geo["city"]
            resolved_location = geo["display_name"]
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"Location provider is currently unavailable. Please retry shortly ({type(exc).__name__}).",
            )
    elif not resolved_location:
        resolved_location = f"Nearby ({lat:.4f}, {lon:.4f})"
        fallback_city = "Nearby"

    return lat, lon, resolved_location, fallback_city


@router.post("/api/search/businesses")
async def search_businesses(
    payload: BusinessSearchRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    user_id = current_user["_id"]

    lat, lon, resolved_location, fallback_city = await _resolve_search_location(payload)

    try:
        elements = await query_overpass_businesses(
            business_type=payload.business_type,
            lat=lat,
            lon=lon,
            radius_meters=payload.radius_meters,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Business search provider (Overpass API) failed or timed out. Please retry ({type(exc).__name__}).",
        )

    now = utc_now()
    normalized_items: list[dict[str, Any]] = []
    for elem in elements:
        norm = normalize_overpass_element(
            elem,
            requested_category=payload.business_type,
            fallback_city=fallback_city,
            now=now,
        )
        if norm:
            normalized_items.append(norm)

    deduped = deduplicate_normalized_businesses(normalized_items)

    stored_docs: list[dict[str, Any]] = []
    for norm in deduped:
        doc = upsert_business_and_contacts(db, norm)
        stored_docs.append(doc)

    # Optional automatic enrichment for first few results when requested
    if payload.filters.enrich_contacts:
        for doc in stored_docs[:5]:
            try:
                await enrich_business_record(db, doc["_id"])
            except Exception as exc:
                logger.warning("Auto-enrichment skipped for %s: %s", doc["_id"], exc)
        stored_docs = [db.businesses.find_one({"_id": d["_id"]}) for d in stored_docs]

    filtered_docs = apply_search_filters(
        stored_docs,
        website_filter=payload.filters.website_filter or "all",
        has_email=bool(payload.filters.has_email),
        has_phone=bool(payload.filters.has_phone),
        min_rating=payload.filters.min_rating,
    )

    total = len(filtered_docs)
    start_idx = (payload.page - 1) * payload.page_size
    end_idx = start_idx + payload.page_size
    page_items = [
        attach_contact_summary(db, doc, user_id=user_id) for doc in filtered_docs[start_idx:end_idx]
    ]

    search_id = f"srch_{uuid.uuid4().hex[:12]}"
    search_doc = {
        "_id": search_id,
        "user_id": user_id,
        "business_type": payload.business_type.strip(),
        "location": payload.location.strip() if payload.location else resolved_location,
        "resolved_location": resolved_location,
        "center": {"lat": lat, "lon": lon},
        "radius_meters": payload.radius_meters,
        "filters": payload.filters.model_dump(),
        "result_business_ids": [d["_id"] for d in filtered_docs],
        "result_count": total,
        "is_saved": payload.save_search,
        "source": "OpenStreetMap / Overpass API",
        "created_at": now,
    }
    db.saved_searches.insert_one(search_doc)
    save_local_snapshot()

    return {
        "search_id": search_id,
        "business_type": search_doc["business_type"],
        "resolved_location": resolved_location,
        "center": {"lat": lat, "lon": lon},
        "total": total,
        "page": payload.page,
        "page_size": payload.page_size,
        "source": "OpenStreetMap / Overpass API",
        "results": page_items,
    }


@router.post("/api/search/businesses/stream")
async def stream_search_businesses(
    payload: BusinessSearchRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> StreamingResponse:
    db = get_db()
    user_id = current_user["_id"]
    lat, lon, resolved_location, fallback_city = await _resolve_search_location(payload)
    now = utc_now()
    search_id = f"srch_{uuid.uuid4().hex[:12]}"

    async def events():
        yield json.dumps(
            {
                "type": "meta",
                "business_type": payload.business_type.strip(),
                "resolved_location": resolved_location,
                "center": {"lat": lat, "lon": lon},
                "page": payload.page,
                "page_size": payload.page_size,
                "source": "OpenStreetMap / Overpass API",
            }
        ) + "\n"

        seen_osm: set[str] = set()
        seen_names: set[tuple[str, str]] = set()
        filtered_ids: list[str] = []
        filtered_total = 0
        discovery_count = 0
        start_idx = (payload.page - 1) * payload.page_size
        end_idx = start_idx + payload.page_size

        try:
            async for element in stream_overpass_businesses(
                business_type=payload.business_type,
                lat=lat,
                lon=lon,
                radius_meters=payload.radius_meters,
            ):
                normalized = normalize_overpass_element(
                    element,
                    requested_category=payload.business_type,
                    fallback_city=fallback_city,
                    now=now,
                )
                if not normalized:
                    continue

                osm_id = (normalized.get("provider_ids") or {}).get("osm_id")
                if osm_id and osm_id in seen_osm:
                    continue
                name_key = (
                    normalized.get("normalized_name", ""),
                    (normalized.get("location") or {}).get("city", "").lower(),
                )
                if name_key[0] and name_key in seen_names:
                    continue
                if osm_id:
                    seen_osm.add(osm_id)
                if name_key[0]:
                    seen_names.add(name_key)

                doc = upsert_business_and_contacts(db, normalized)
                should_enrich = payload.filters.enrich_contacts and discovery_count < 5
                preview_sent = False
                can_preview = (
                    should_enrich
                    and (payload.filters.website_filter or "all") == "all"
                    and not payload.filters.has_email
                    and not payload.filters.has_phone
                )
                if can_preview:
                    preview_matches = apply_search_filters(
                        [doc],
                        website_filter="all",
                        has_email=False,
                        has_phone=False,
                        min_rating=payload.filters.min_rating,
                    )
                    if preview_matches and start_idx <= filtered_total < end_idx:
                        preview = attach_contact_summary(db, doc, user_id=user_id)
                        yield json.dumps(
                            jsonable_encoder({"type": "result", "business": preview})
                        ) + "\n"
                        preview_sent = True

                if should_enrich:
                    try:
                        await enrich_business_record(db, doc["_id"])
                    except Exception as exc:
                        logger.warning("Auto-enrichment skipped for %s: %s", doc["_id"], exc)
                    doc = db.businesses.find_one({"_id": doc["_id"]}) or doc
                discovery_count += 1

                filtered = apply_search_filters(
                    [doc],
                    website_filter=payload.filters.website_filter or "all",
                    has_email=bool(payload.filters.has_email),
                    has_phone=bool(payload.filters.has_phone),
                    min_rating=payload.filters.min_rating,
                )
                if not filtered:
                    continue

                filtered_ids.append(doc["_id"])
                if start_idx <= filtered_total < end_idx:
                    result = attach_contact_summary(db, doc, user_id=user_id)
                    event_type = "update" if preview_sent else "result"
                    yield json.dumps(
                        jsonable_encoder({"type": event_type, "business": result})
                    ) + "\n"
                filtered_total += 1

            search_doc = {
                "_id": search_id,
                "user_id": user_id,
                "business_type": payload.business_type.strip(),
                "location": payload.location.strip() if payload.location else resolved_location,
                "resolved_location": resolved_location,
                "center": {"lat": lat, "lon": lon},
                "radius_meters": payload.radius_meters,
                "filters": payload.filters.model_dump(),
                "result_business_ids": filtered_ids,
                "result_count": filtered_total,
                "is_saved": payload.save_search,
                "source": "OpenStreetMap / Overpass API",
                "created_at": now,
            }
            db.saved_searches.insert_one(search_doc)
            save_local_snapshot()
            yield json.dumps(
                {
                    "type": "complete",
                    "search_id": search_id,
                    "business_type": search_doc["business_type"],
                    "resolved_location": resolved_location,
                    "center": {"lat": lat, "lon": lon},
                    "total": filtered_total,
                    "page": payload.page,
                    "page_size": payload.page_size,
                    "source": search_doc["source"],
                }
            ) + "\n"
        except httpx.HTTPError as exc:
            yield json.dumps(
                {
                    "type": "error",
                    "message": f"Business search provider (Overpass API) failed or timed out. Please retry ({type(exc).__name__}).",
                }
            ) + "\n"
        except Exception:
            logger.exception("Streaming business search failed")
            yield json.dumps(
                {"type": "error", "message": "Search could not be completed. Please retry."}
            ) + "\n"

    return StreamingResponse(
        events(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/searches")
def list_searches(
    saved_only: bool = False,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    query: dict[str, Any] = {"user_id": current_user["_id"]}
    if saved_only:
        query["is_saved"] = True
    items = list(db.saved_searches.find(query).sort("created_at", -1).limit(30))
    for item in items:
        item["id"] = item["_id"]
    return {"searches": items}


@router.get("/api/searches/{search_id}")
def get_search(
    search_id: str,
    page: int = 1,
    page_size: int = 20,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    search_doc = db.saved_searches.find_one({"_id": search_id, "user_id": current_user["_id"]})
    if not search_doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Search not found")

    biz_ids = search_doc.get("result_business_ids", [])
    start_idx = (page - 1) * page_size
    end_idx = start_idx + page_size
    page_ids = biz_ids[start_idx:end_idx]
    docs = [db.businesses.find_one({"_id": bid}) for bid in page_ids]
    results = [attach_contact_summary(db, d, current_user["_id"]) for d in docs if d]
    return {
        "search_id": search_doc["_id"],
        "business_type": search_doc["business_type"],
        "location": search_doc["location"],
        "resolved_location": search_doc.get("resolved_location"),
        "center": search_doc.get("center"),
        "is_saved": search_doc.get("is_saved", False),
        "total": len(biz_ids),
        "page": page,
        "page_size": page_size,
        "results": results,
    }


@router.post("/api/searches/{search_id}/save")
def toggle_save_search(
    search_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    search_doc = db.saved_searches.find_one({"_id": search_id, "user_id": current_user["_id"]})
    if not search_doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Search not found")
    new_val = not bool(search_doc.get("is_saved", False))
    db.saved_searches.update_one({"_id": search_id}, {"$set": {"is_saved": new_val}})
    save_local_snapshot()
    return {"search_id": search_id, "is_saved": new_val}


@router.delete("/api/searches/{search_id}")
def delete_search(
    search_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, str]:
    db = get_db()
    result = db.saved_searches.delete_one({"_id": search_id, "user_id": current_user["_id"]})
    if result.deleted_count == 0:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Search not found")
    save_local_snapshot()
    return {"status": "deleted", "search_id": search_id}


@router.get("/api/businesses/{business_id}")
def get_business_details(
    business_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    biz = db.businesses.find_one({"_id": business_id})
    if not biz:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business not found")

    contacts = list(db.contact_points.find({"business_id": business_id}))
    for c in contacts:
        c["id"] = c["_id"]
    evidence = list(db.research_evidence.find({"business_id": business_id}).sort("retrieved_at", -1))
    for ev in evidence:
        ev["id"] = ev["_id"]

    prospect = db.prospects.find_one({"user_id": current_user["_id"], "business_id": business_id})
    messages = []
    if prospect:
        messages = list(
            db.messages.find({"user_id": current_user["_id"], "prospect_id": prospect["_id"]}).sort("created_at", -1)
        )
        for m in messages:
            m["id"] = m["_id"]

    ai_summary = generate_business_research_summary(biz, contacts, evidence)
    enriched_biz = attach_contact_summary(db, biz, current_user["_id"])

    return {
        "business": enriched_biz,
        "contact_points": contacts,
        "research_evidence": evidence,
        "ai_research": ai_summary,
        "prospect": {**prospect, "id": prospect["_id"]} if prospect else None,
        "messages": messages,
    }


@router.post("/api/businesses/{business_id}/refresh")
async def refresh_business(
    business_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    if not db.businesses.find_one({"_id": business_id}):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business not found")
    await enrich_business_record(db, business_id)
    return get_business_details(business_id, current_user=current_user)


@router.patch("/api/businesses/{business_id}/contacts")
def correct_business_contact(
    business_id: str,
    payload: ContactCorrectionRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    biz = db.businesses.find_one({"_id": business_id})
    if not biz:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Business not found")

    now = utc_now()
    val = payload.value.strip() if payload.value else None
    updates: dict[str, Any] = {"updated_at": now, "last_checked_at": now}

    if payload.type == "website":
        updates["website_url"] = val
        updates["website_status"] = "website_found" if val else "no_website_found"
    elif payload.type in ("email", "phone", "whatsapp"):
        updates[payload.type] = val
    elif payload.type in ("instagram", "facebook", "linkedin"):
        socials = dict(biz.get("social_profiles") or {})
        socials[payload.type] = val
        updates["social_profiles"] = socials

    db.businesses.update_one({"_id": business_id}, {"$set": updates})
    _upsert_contact_point(
        db,
        business_id=business_id,
        contact_type=payload.type,
        value=val,
        public_source=f"User correction ({current_user['email']})",
        source_url=None,
        verification_status=payload.verification_status,
        confidence=1.0 if payload.verification_status == "verified" else 0.7,
        checked_at=now,
    )
    if payload.note:
        db.research_evidence.insert_one(
            {
                "_id": f"ev_{uuid.uuid4().hex[:12]}",
                "business_id": business_id,
                "field": payload.type,
                "evidence_summary": payload.note,
                "source_url": None,
                "source_name": "User Verification",
                "retrieved_at": now,
            }
        )
    save_local_snapshot()
    return get_business_details(business_id, current_user=current_user)
