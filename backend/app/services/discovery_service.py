import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Optional

import httpx

from app.config import get_settings
from app.db import save_local_snapshot

logger = logging.getLogger(__name__)

# Maps common business type keywords to OpenStreetMap tag selectors
CATEGORY_TAG_MAP: dict[str, list[tuple[str, str]]] = {
    "restaurant": [("amenity", "restaurant"), ("amenity", "fast_food"), ("amenity", "cafe")],
    "restaurants": [("amenity", "restaurant"), ("amenity", "fast_food"), ("amenity", "cafe")],
    "cafe": [("amenity", "cafe")],
    "cafes": [("amenity", "cafe")],
    "hotel": [("tourism", "hotel"), ("tourism", "guest_house"), ("tourism", "hostel")],
    "hotels": [("tourism", "hotel"), ("tourism", "guest_house"), ("tourism", "hostel")],
    "hospital": [("amenity", "hospital")],
    "hospitals": [("amenity", "hospital")],
    "clinic": [("amenity", "clinic"), ("amenity", "doctors"), ("healthcare", "clinic")],
    "clinics": [("amenity", "clinic"), ("amenity", "doctors"), ("healthcare", "clinic")],
    "dentist": [("amenity", "dentist")],
    "dentists": [("amenity", "dentist")],
    "pharmacy": [("amenity", "pharmacy")],
    "pharmacies": [("amenity", "pharmacy")],
    "gym": [("leisure", "fitness_centre"), ("leisure", "sports_centre")],
    "gyms": [("leisure", "fitness_centre"), ("leisure", "sports_centre")],
    "fitness": [("leisure", "fitness_centre"), ("leisure", "sports_centre")],
    "school": [("amenity", "school"), ("amenity", "college"), ("amenity", "coaching")],
    "schools": [("amenity", "school"), ("amenity", "college")],
    "salon": [("shop", "hairdresser"), ("shop", "beauty")],
    "salons": [("shop", "hairdresser"), ("shop", "beauty")],
    "real estate": [("office", "estate_agent")],
    "real-estate": [("office", "estate_agent")],
    "real estate agency": [("office", "estate_agent")],
    "bakery": [("shop", "bakery")],
    "bakeries": [("shop", "bakery")],
    "supermarket": [("shop", "supermarket")],
    "pharmacy": [("amenity", "pharmacy")],
}


def normalize_business_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()


def _normalize_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    cleaned = url.strip()
    if not cleaned:
        return None
    if not cleaned.startswith(("http://", "https://")):
        cleaned = f"https://{cleaned}"
    return cleaned


def _extract_address(tags: dict[str, Any], fallback_city: str = "") -> tuple[str, dict[str, str]]:
    parts = [
        tags.get("addr:housenumber"),
        tags.get("addr:street"),
        tags.get("addr:suburb") or tags.get("addr:neighbourhood"),
        tags.get("addr:city") or tags.get("addr:town") or tags.get("addr:village") or fallback_city,
        tags.get("addr:state"),
        tags.get("addr:postcode"),
    ]
    clean_parts = [p.strip() for p in parts if isinstance(p, str) and p.strip()]
    address_str = ", ".join(clean_parts) if clean_parts else (tags.get("addr:full") or "")
    location_obj = {
        "city": (tags.get("addr:city") or tags.get("addr:town") or fallback_city or "").strip(),
        "area": (tags.get("addr:suburb") or tags.get("addr:neighbourhood") or "").strip(),
        "state": (tags.get("addr:state") or "").strip(),
        "country": (tags.get("addr:country") or "").strip(),
    }
    return address_str, location_obj


def _build_overpass_query(business_type: str, lat: float, lon: float, radius: int) -> str:
    key = business_type.strip().lower()
    selectors = CATEGORY_TAG_MAP.get(key)
    if not selectors:
        # Try singular/plural match or fallback to regex name/amenity search
        singular = key.rstrip("s")
        selectors = CATEGORY_TAG_MAP.get(singular)

    lines = ["[out:json][timeout:25];", "("]
    if selectors:
        for k, v in selectors:
            lines.append(f'  nwr["{k}"="{v}"](around:{radius},{lat},{lon});')
    else:
        safe_kw = re.sub(r'["\\]', "", key)
        lines.append(f'  nwr["name"~"{safe_kw}",i](around:{radius},{lat},{lon});')
        lines.append(f'  nwr["amenity"~"{safe_kw}",i](around:{radius},{lat},{lon});')
        lines.append(f'  nwr["shop"~"{safe_kw}",i](around:{radius},{lat},{lon});')
        lines.append(f'  nwr["office"~"{safe_kw}",i](around:{radius},{lat},{lon});')
    lines.append(");")
    lines.append("out center 100;")
    return "\n".join(lines)


async def geocode_location(location: str) -> dict[str, Any]:
    settings = get_settings()
    headers = {"User-Agent": settings.NOMINATIM_USER_AGENT}
    params = {"q": location, "format": "json", "limit": 1, "addressdetails": 1}
    async with httpx.AsyncClient(timeout=settings.HTTP_TIMEOUT_SECONDS) as client:
        resp = await client.get("https://nominatim.openstreetmap.org/search", params=params, headers=headers)
        resp.raise_for_status()
        data = resp.json()
    if not data:
        raise ValueError(f"Could not find location '{location}'. Please try a more specific city or area name.")
    top = data[0]
    address_details = top.get("address", {})
    city_name = (
        address_details.get("city")
        or address_details.get("town")
        or address_details.get("village")
        or address_details.get("county")
        or location
    )
    return {
        "lat": float(top["lat"]),
        "lon": float(top["lon"]),
        "display_name": top.get("display_name", location),
        "city": city_name,
    }


async def query_overpass_businesses(
    business_type: str,
    lat: float,
    lon: float,
    radius_meters: int,
) -> list[dict[str, Any]]:
    settings = get_settings()
    query = _build_overpass_query(business_type, lat, lon, radius_meters)
    headers = {"User-Agent": settings.NOMINATIM_USER_AGENT}
    async with httpx.AsyncClient(timeout=max(settings.HTTP_TIMEOUT_SECONDS, 25)) as client:
        resp = await client.post(settings.OVERPASS_ENDPOINT, data={"data": query}, headers=headers)
        resp.raise_for_status()
        payload = resp.json()
    return payload.get("elements", [])


async def stream_overpass_businesses(
    business_type: str,
    lat: float,
    lon: float,
    radius_meters: int,
) -> AsyncIterator[dict[str, Any]]:
    settings = get_settings()
    query = _build_overpass_query(business_type, lat, lon, radius_meters)
    headers = {"User-Agent": settings.NOMINATIM_USER_AGENT}
    decoder = json.JSONDecoder()

    async with httpx.AsyncClient(timeout=max(settings.HTTP_TIMEOUT_SECONDS, 25)) as client:
        async with client.stream(
            "POST",
            settings.OVERPASS_ENDPOINT,
            data={"data": query},
            headers=headers,
        ) as response:
            response.raise_for_status()
            buffer = ""
            reading_elements = False
            elements_finished = False

            async for chunk in response.aiter_text():
                buffer += chunk
                while True:
                    if not reading_elements:
                        marker = buffer.find('"elements"')
                        if marker < 0:
                            buffer = buffer[-16:]
                            break
                        array_start = buffer.find("[", marker)
                        if array_start < 0:
                            buffer = buffer[marker:]
                            break
                        buffer = buffer[array_start + 1 :]
                        reading_elements = True

                    buffer = buffer.lstrip()
                    if buffer.startswith(","):
                        buffer = buffer[1:].lstrip()
                    if buffer.startswith("]"):
                        elements_finished = True
                        break
                    if not buffer:
                        break

                    try:
                        element, consumed = decoder.raw_decode(buffer)
                    except json.JSONDecodeError:
                        break
                    if not isinstance(element, dict):
                        raise ValueError("Business search provider returned an invalid element.")
                    yield element
                    buffer = buffer[consumed:]

                if elements_finished:
                    return

            if not reading_elements or not elements_finished:
                raise ValueError("Business search provider returned an incomplete response.")


def normalize_overpass_element(
    element: dict[str, Any],
    requested_category: str,
    fallback_city: str,
    now: datetime,
) -> Optional[dict[str, Any]]:
    tags = element.get("tags") or {}
    name = (tags.get("name") or "").strip()
    if not name:
        return None

    osm_id = f"{element.get('type', 'node')}/{element.get('id')}"
    lat = element.get("lat") or (element.get("center") or {}).get("lat")
    lon = element.get("lon") or (element.get("center") or {}).get("lon")
    address_str, location_obj = _extract_address(tags, fallback_city=fallback_city)

    website_url = _normalize_url(tags.get("website") or tags.get("contact:website") or tags.get("url"))
    phone = (tags.get("phone") or tags.get("contact:phone") or "").strip() or None
    email = (tags.get("email") or tags.get("contact:email") or "").strip() or None
    instagram = _normalize_url(tags.get("contact:instagram"))
    facebook = _normalize_url(tags.get("contact:facebook"))
    linkedin = _normalize_url(tags.get("contact:linkedin"))
    whatsapp_tag = (tags.get("contact:whatsapp") or "").strip() or None

    # Honest website status: OSM lacking a website tag means "not_checked", not verified absence
    website_status = "website_found" if website_url else "not_checked"

    category = (
        tags.get("amenity")
        or tags.get("tourism")
        or tags.get("shop")
        or tags.get("leisure")
        or tags.get("office")
        or requested_category
    )

    social_profiles: dict[str, Optional[str]] = {
        "instagram": instagram,
        "facebook": facebook,
        "linkedin": linkedin,
    }

    return {
        "name": name,
        "normalized_name": normalize_business_name(name),
        "category": category.replace("_", " ").title(),
        "requested_category": requested_category.strip(),
        "address": address_str or "Not available from provider",
        "location": location_obj,
        "geo": {"lat": lat, "lon": lon} if lat is not None and lon is not None else None,
        "phone": phone,
        "email": email,
        "whatsapp": whatsapp_tag,
        "website_url": website_url,
        "website_status": website_status,
        "rating": None,  # OpenStreetMap does not supply star ratings
        "review_count": None,
        "social_profiles": social_profiles,
        "provider_ids": {"osm_id": osm_id},
        "source": "OpenStreetMap / Overpass API",
        "source_url": f"https://www.openstreetmap.org/{osm_id}",
        "last_checked_at": now,
    }


def upsert_business_and_contacts(db: Any, normalized: dict[str, Any]) -> dict[str, Any]:
    now = normalized["last_checked_at"]
    osm_id = normalized["provider_ids"]["osm_id"]
    city = normalized["location"].get("city", "")

    existing = db.businesses.find_one({"provider_ids.osm_id": osm_id})
    if not existing and normalized["normalized_name"]:
        existing = db.businesses.find_one(
            {
                "normalized_name": normalized["normalized_name"],
                "location.city": city,
            }
        )

    if existing:
        business_id = existing["_id"]
        updates: dict[str, Any] = {
            "last_checked_at": now,
            "updated_at": now,
        }
        # Merge without clobbering richer enriched values
        if not existing.get("website_url") and normalized.get("website_url"):
            updates["website_url"] = normalized["website_url"]
            updates["website_status"] = "website_found"
        if not existing.get("phone") and normalized.get("phone"):
            updates["phone"] = normalized["phone"]
        if not existing.get("email") and normalized.get("email"):
            updates["email"] = normalized["email"]
        if (not existing.get("address") or existing.get("address") == "Not available from provider") and normalized.get("address"):
            updates["address"] = normalized["address"]
        db.businesses.update_one({"_id": business_id}, {"$set": updates})
        business_doc = db.businesses.find_one({"_id": business_id})
    else:
        business_id = f"biz_{uuid.uuid4().hex[:12]}"
        business_doc = {
            "_id": business_id,
            "name": normalized["name"],
            "normalized_name": normalized["normalized_name"],
            "category": normalized["category"],
            "address": normalized["address"],
            "location": normalized["location"],
            "geo": normalized["geo"],
            "phone": normalized["phone"],
            "email": normalized["email"],
            "whatsapp": normalized["whatsapp"],
            "website_url": normalized["website_url"],
            "website_status": normalized["website_status"],
            "rating": normalized["rating"],
            "review_count": normalized["review_count"],
            "social_profiles": normalized["social_profiles"],
            "provider_ids": normalized["provider_ids"],
            "source": normalized["source"],
            "source_url": normalized["source_url"],
            "last_checked_at": now,
            "created_at": now,
            "updated_at": now,
        }
        db.businesses.insert_one(business_doc)

    # Record contact points honestly
    _upsert_contact_point(
        db,
        business_id=business_id,
        contact_type="website",
        value=normalized.get("website_url"),
        public_source=normalized["source"],
        source_url=normalized["source_url"],
        verification_status="unverified" if normalized.get("website_url") else "not_checked",
        confidence=0.85 if normalized.get("website_url") else 0.0,
        checked_at=now,
    )
    _upsert_contact_point(
        db,
        business_id=business_id,
        contact_type="phone",
        value=normalized.get("phone"),
        public_source=normalized["source"],
        source_url=normalized["source_url"],
        verification_status="unverified" if normalized.get("phone") else "not_found",
        confidence=0.8 if normalized.get("phone") else 0.0,
        checked_at=now,
    )
    _upsert_contact_point(
        db,
        business_id=business_id,
        contact_type="email",
        value=normalized.get("email"),
        public_source=normalized["source"],
        source_url=normalized["source_url"],
        verification_status="unverified" if normalized.get("email") else "not_checked",
        confidence=0.8 if normalized.get("email") else 0.0,
        checked_at=now,
    )
    _upsert_contact_point(
        db,
        business_id=business_id,
        contact_type="whatsapp",
        value=normalized.get("whatsapp"),
        public_source=normalized["source"],
        source_url=normalized["source_url"],
        verification_status="unverified" if normalized.get("whatsapp") else "not_checked",
        confidence=0.75 if normalized.get("whatsapp") else 0.0,
        checked_at=now,
    )
    for social_key in ("instagram", "facebook", "linkedin"):
        val = (normalized.get("social_profiles") or {}).get(social_key)
        if val:
            _upsert_contact_point(
                db,
                business_id=business_id,
                contact_type=social_key,
                value=val,
                public_source=normalized["source"],
                source_url=normalized["source_url"],
                verification_status="unverified",
                confidence=0.8,
                checked_at=now,
            )

    # Record discovery evidence once per source if missing
    existing_ev = db.research_evidence.find_one(
        {"business_id": business_id, "source_name": normalized["source"], "field": "profile"}
    )
    if not existing_ev:
        db.research_evidence.insert_one(
            {
                "_id": f"ev_{uuid.uuid4().hex[:12]}",
                "business_id": business_id,
                "field": "profile",
                "evidence_summary": f"Listed on OpenStreetMap as {normalized['category']} at {normalized['address']}.",
                "source_url": normalized["source_url"],
                "source_name": normalized["source"],
                "retrieved_at": now,
            }
        )

    save_local_snapshot()
    return business_doc


def _upsert_contact_point(
    db: Any,
    business_id: str,
    contact_type: str,
    value: Optional[str],
    public_source: str,
    source_url: Optional[str],
    verification_status: str,
    confidence: float,
    checked_at: datetime,
) -> None:
    existing = db.contact_points.find_one({"business_id": business_id, "type": contact_type})
    if existing:
        # Do not overwrite a verified or found contact with empty/not_checked
        if existing.get("value") and not value:
            return
        if existing.get("verification_status") == "verified" and verification_status != "verified":
            return
        db.contact_points.update_one(
            {"_id": existing["_id"]},
            {
                "$set": {
                    "value": value,
                    "public_source": public_source,
                    "source_url": source_url,
                    "verification_status": verification_status,
                    "confidence": confidence,
                    "last_checked_at": checked_at,
                }
            },
        )
    else:
        db.contact_points.insert_one(
            {
                "_id": f"cp_{uuid.uuid4().hex[:12]}",
                "business_id": business_id,
                "type": contact_type,
                "value": value,
                "public_source": public_source,
                "source_url": source_url,
                "verification_status": verification_status,
                "confidence": confidence,
                "last_checked_at": checked_at,
            }
        )


def attach_contact_summary(db: Any, business: dict[str, Any], user_id: str) -> dict[str, Any]:
    contacts = list(db.contact_points.find({"business_id": business["_id"]}))
    prospect = db.prospects.find_one({"user_id": user_id, "business_id": business["_id"]})
    contact_map = {c["type"]: c for c in contacts}
    return {
        **business,
        "id": business["_id"],
        "contacts": contact_map,
        "is_saved_prospect": prospect is not None,
        "prospect_id": prospect["_id"] if prospect else None,
        "prospect_status": prospect.get("status") if prospect else None,
    }


def apply_search_filters(
    businesses: list[dict[str, Any]],
    website_filter: str = "all",
    has_email: bool = False,
    has_phone: bool = False,
    min_rating: Optional[float] = None,
) -> list[dict[str, Any]]:
    filtered = []
    for biz in businesses:
        if website_filter == "has_website" and biz.get("website_status") != "website_found":
            continue
        if website_filter == "no_website_verified" and biz.get("website_status") != "no_website_found":
            continue
        if has_email and not biz.get("email"):
            continue
        if has_phone and not biz.get("phone"):
            continue
        if min_rating is not None:
            rating = biz.get("rating")
            if rating is None or rating < min_rating:
                continue
        filtered.append(biz)
    return filtered


def deduplicate_normalized_businesses(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen_keys: set[tuple[str, str]] = set()
    seen_osm: set[str] = set()
    deduped: list[dict[str, Any]] = []
    for item in items:
        osm_id = (item.get("provider_ids") or {}).get("osm_id")
        if osm_id and osm_id in seen_osm:
            continue
        name_key = (item.get("normalized_name", ""), (item.get("location") or {}).get("city", "").lower())
        if name_key[0] and name_key in seen_keys:
            continue
        if osm_id:
            seen_osm.add(osm_id)
        if name_key[0]:
            seen_keys.add(name_key)
        deduped.append(item)
    return deduped
