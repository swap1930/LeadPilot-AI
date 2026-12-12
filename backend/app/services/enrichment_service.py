import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup
from email_validator import EmailNotValidError, validate_email

from app.config import get_settings
from app.db import save_local_snapshot
from app.services.discovery_service import _upsert_contact_point

logger = logging.getLogger(__name__)

DIRECTORY_DOMAINS = {
    "facebook.com",
    "instagram.com",
    "linkedin.com",
    "twitter.com",
    "x.com",
    "youtube.com",
    "zomato.com",
    "swiggy.com",
    "justdial.com",
    "yelp.com",
    "tripadvisor.com",
    "tripadvisor.in",
    "google.com",
    "maps.google.com",
    "openstreetmap.org",
    "wikipedia.org",
    "indiamart.com",
    "sulekha.com",
    "magicpin.in",
    "practo.com",
}

IGNORED_EMAIL_DOMAINS = {
    "example.com",
    "sentry.io",
    "wixpress.com",
    "schema.org",
    "w3.org",
    "googleapis.com",
}

EMAIL_REGEX = re.compile(r"[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}")
PHONE_REGEX = re.compile(r"(?:\+?\d[\d\-\s()]{7,18}\d)")


def _is_valid_public_email(raw_email: str) -> Optional[str]:
    candidate = raw_email.strip().lower().rstrip(".,;:")
    if not candidate or len(candidate) > 120:
        return None
    if any(candidate.endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".css", ".js")):
        return None
    domain = candidate.split("@")[-1]
    if domain in IGNORED_EMAIL_DOMAINS:
        return None
    try:
        info = validate_email(candidate, check_deliverability=False)
        return info.normalized
    except EmailNotValidError:
        return None


def _extract_domain(url: str) -> str:
    netloc = urlparse(url).netloc.lower()
    if netloc.startswith("www."):
        netloc = netloc[4:]
    return netloc


def _ddgs_search(query: str, max_results: int = 6) -> list[dict[str, str]]:
    try:
        from duckduckgo_search import DDGS
    except ImportError:
        logger.warning("duckduckgo_search package is not installed")
        return []

    results: list[dict[str, str]] = []
    with DDGS() as ddgs:
        for item in ddgs.text(query, max_results=max_results):
            results.append(
                {
                    "title": item.get("title", ""),
                    "href": item.get("href", ""),
                    "body": item.get("body", ""),
                }
            )
    return results


def _tokens_match(business_name: str, text: str) -> bool:
    tokens = [t for t in re.findall(r"[a-z0-9]+", business_name.lower()) if len(t) > 2]
    if not tokens:
        return False
    lower_text = text.lower()
    matches = sum(1 for t in tokens if t in lower_text)
    return matches >= max(1, min(2, len(tokens)))


def extract_contacts_from_html(html: str, page_url: str) -> dict[str, Any]:
    soup = BeautifulSoup(html, "html.parser")
    emails: set[str] = set()
    phones: set[str] = set()
    whatsapp_links: set[str] = set()
    social_links: dict[str, Optional[str]] = {"instagram": None, "facebook": None, "linkedin": None}
    contact_subpage: Optional[str] = None

    for tag in soup.find_all("a", href=True):
        href = tag["href"].strip()
        lower_href = href.lower()

        if lower_href.startswith("mailto:"):
            addr = href[7:].split("?")[0]
            valid = _is_valid_public_email(addr)
            if valid:
                emails.add(valid)
        elif lower_href.startswith("tel:"):
            phone_val = href[4:].strip()
            if len(re.sub(r"\D", "", phone_val)) >= 7:
                phones.add(phone_val)
        elif "wa.me/" in lower_href or "api.whatsapp.com/send" in lower_href:
            full_wa = urljoin(page_url, href)
            whatsapp_links.add(full_wa)
        elif "instagram.com/" in lower_href and not social_links["instagram"]:
            social_links["instagram"] = urljoin(page_url, href)
        elif "facebook.com/" in lower_href and not social_links["facebook"]:
            social_links["facebook"] = urljoin(page_url, href)
        elif "linkedin.com/" in lower_href and not social_links["linkedin"]:
            social_links["linkedin"] = urljoin(page_url, href)
        elif not contact_subpage and any(k in lower_href for k in ("/contact", "contact-us", "/about")):
            resolved = urljoin(page_url, href)
            if _extract_domain(resolved) == _extract_domain(page_url):
                contact_subpage = resolved

    visible_text = soup.get_text(" ", strip=True)
    for match in EMAIL_REGEX.findall(visible_text):
        valid = _is_valid_public_email(match)
        if valid:
            emails.add(valid)

    return {
        "emails": sorted(emails),
        "phones": sorted(phones),
        "whatsapp_links": sorted(whatsapp_links),
        "social_links": social_links,
        "contact_subpage": contact_subpage,
    }


async def enrich_business_record(db: Any, business_id: str) -> dict[str, Any]:
    """Enrich a business record using permitted public web search (DDGS) and website parsing (HTTPX + BS4)."""
    business = db.businesses.find_one({"_id": business_id})
    if not business:
        raise ValueError("Business not found")

    settings = get_settings()
    now = datetime.now(timezone.utc)
    city = (business.get("location") or {}).get("city", "")
    website_url = business.get("website_url")
    website_status = business.get("website_status", "not_checked")

    # Step 1: If no website_url yet, perform public web search via DDGS
    if not website_url:
        query = f'"{business["name"]}" {city}'.strip()
        try:
            ddgs_results = _ddgs_search(query, max_results=6)
            discovered_site: Optional[str] = None
            discovered_socials: dict[str, str] = {}

            for res in ddgs_results:
                href = (res.get("href") or "").strip()
                if not href.startswith(("http://", "https://")):
                    continue
                domain = _extract_domain(href)
                combined_text = f"{res.get('title', '')} {res.get('body', '')} {href}"
                if not _tokens_match(business["name"], combined_text):
                    continue

                if "instagram.com" in domain and "instagram" not in discovered_socials:
                    discovered_socials["instagram"] = href
                elif "facebook.com" in domain and "facebook" not in discovered_socials:
                    discovered_socials["facebook"] = href
                elif "linkedin.com" in domain and "linkedin" not in discovered_socials:
                    discovered_socials["linkedin"] = href
                elif domain not in DIRECTORY_DOMAINS and not discovered_site:
                    discovered_site = href

            if discovered_site:
                website_url = discovered_site
                website_status = "website_found"
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="website",
                    value=website_url,
                    public_source="DuckDuckGo Web Search",
                    source_url=website_url,
                    verification_status="verified",
                    confidence=0.8,
                    checked_at=now,
                )
                db.research_evidence.insert_one(
                    {
                        "_id": f"ev_{uuid.uuid4().hex[:12]}",
                        "business_id": business_id,
                        "field": "website",
                        "evidence_summary": f"Public web search matched website {website_url} for {business['name']}.",
                        "source_url": website_url,
                        "source_name": "DuckDuckGo Web Search",
                        "retrieved_at": now,
                    }
                )
            elif ddgs_results:
                website_status = "no_website_found"
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="website",
                    value=None,
                    public_source="DuckDuckGo Web Search",
                    source_url=None,
                    verification_status="not_found",
                    confidence=0.7,
                    checked_at=now,
                )
                db.research_evidence.insert_one(
                    {
                        "_id": f"ev_{uuid.uuid4().hex[:12]}",
                        "business_id": business_id,
                        "field": "website",
                        "evidence_summary": f"Public web search returned results for '{query}', but no official standalone website was found.",
                        "source_url": None,
                        "source_name": "DuckDuckGo Web Search",
                        "retrieved_at": now,
                    }
                )
            else:
                website_status = "not_checked"

            # Record any social links discovered via search
            social_updates = dict(business.get("social_profiles") or {})
            for s_key, s_url in discovered_socials.items():
                if not social_updates.get(s_key):
                    social_updates[s_key] = s_url
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type=s_key,
                    value=s_url,
                    public_source="DuckDuckGo Web Search",
                    source_url=s_url,
                    verification_status="verified",
                    confidence=0.75,
                    checked_at=now,
                )
            db.businesses.update_one(
                {"_id": business_id},
                {
                    "$set": {
                        "website_url": website_url,
                        "website_status": website_status,
                        "social_profiles": social_updates,
                        "last_checked_at": now,
                        "updated_at": now,
                    }
                },
            )
        except Exception as exc:
            logger.warning("Web search failed for %s: %s", business_id, exc)
            db.businesses.update_one(
                {"_id": business_id},
                {"$set": {"website_status": "check_failed", "last_checked_at": now, "updated_at": now}},
            )

    # Step 2: If website_url is present, fetch homepage and contact page via HTTPX + BeautifulSoup
    if website_url:
        headers = {"User-Agent": settings.NOMINATIM_USER_AGENT}
        try:
            async with httpx.AsyncClient(
                timeout=settings.HTTP_TIMEOUT_SECONDS,
                follow_redirects=True,
                headers=headers,
            ) as client:
                resp = await client.get(website_url)
                resp.raise_for_status()
                extracted = extract_contacts_from_html(resp.text, str(resp.url))

                if extracted.get("contact_subpage"):
                    try:
                        sub_resp = await client.get(extracted["contact_subpage"])
                        if sub_resp.status_code == 200:
                            sub_data = extract_contacts_from_html(sub_resp.text, str(sub_resp.url))
                            extracted["emails"] = sorted(set(extracted["emails"]) | set(sub_data["emails"]))
                            extracted["phones"] = sorted(set(extracted["phones"]) | set(sub_data["phones"]))
                            extracted["whatsapp_links"] = sorted(
                                set(extracted["whatsapp_links"]) | set(sub_data["whatsapp_links"])
                            )
                            for sk in ("instagram", "facebook", "linkedin"):
                                if not extracted["social_links"].get(sk) and sub_data["social_links"].get(sk):
                                    extracted["social_links"][sk] = sub_data["social_links"][sk]
                    except Exception:
                        pass

            business = db.businesses.find_one({"_id": business_id})
            biz_updates: dict[str, Any] = {
                "website_status": "website_found",
                "last_checked_at": now,
                "updated_at": now,
            }
            _upsert_contact_point(
                db,
                business_id=business_id,
                contact_type="website",
                value=website_url,
                public_source="Business Website",
                source_url=website_url,
                verification_status="verified",
                confidence=0.95,
                checked_at=now,
            )

            if extracted["emails"]:
                primary_email = extracted["emails"][0]
                if not business.get("email"):
                    biz_updates["email"] = primary_email
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="email",
                    value=primary_email,
                    public_source="Business Website",
                    source_url=website_url,
                    verification_status="verified",
                    confidence=0.9,
                    checked_at=now,
                )
                db.research_evidence.insert_one(
                    {
                        "_id": f"ev_{uuid.uuid4().hex[:12]}",
                        "business_id": business_id,
                        "field": "email",
                        "evidence_summary": f"Found public email {primary_email} on {website_url}.",
                        "source_url": website_url,
                        "source_name": "Business Website",
                        "retrieved_at": now,
                    }
                )
            elif not business.get("email"):
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="email",
                    value=None,
                    public_source="Business Website",
                    source_url=website_url,
                    verification_status="not_found",
                    confidence=0.7,
                    checked_at=now,
                )

            if extracted["phones"] and not business.get("phone"):
                biz_updates["phone"] = extracted["phones"][0]
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="phone",
                    value=extracted["phones"][0],
                    public_source="Business Website",
                    source_url=website_url,
                    verification_status="verified",
                    confidence=0.85,
                    checked_at=now,
                )

            # WhatsApp ONLY when explicit wa.me / api.whatsapp.com link is found
            if extracted["whatsapp_links"]:
                wa_val = extracted["whatsapp_links"][0]
                biz_updates["whatsapp"] = wa_val
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="whatsapp",
                    value=wa_val,
                    public_source="Business Website",
                    source_url=website_url,
                    verification_status="verified",
                    confidence=0.95,
                    checked_at=now,
                )
            elif not business.get("whatsapp"):
                _upsert_contact_point(
                    db,
                    business_id=business_id,
                    contact_type="whatsapp",
                    value=None,
                    public_source="Business Website",
                    source_url=website_url,
                    verification_status="not_found",
                    confidence=0.7,
                    checked_at=now,
                )

            social_updates = dict(business.get("social_profiles") or {})
            for sk in ("instagram", "facebook", "linkedin"):
                found_social = extracted["social_links"].get(sk)
                if found_social:
                    if not social_updates.get(sk):
                        social_updates[sk] = found_social
                    _upsert_contact_point(
                        db,
                        business_id=business_id,
                        contact_type=sk,
                        value=found_social,
                        public_source="Business Website",
                        source_url=website_url,
                        verification_status="verified",
                        confidence=0.9,
                        checked_at=now,
                    )
            biz_updates["social_profiles"] = social_updates
            db.businesses.update_one({"_id": business_id}, {"$set": biz_updates})

        except Exception as exc:
            logger.warning("Website fetch failed for %s (%s): %s", business_id, website_url, exc)
            db.research_evidence.insert_one(
                {
                    "_id": f"ev_{uuid.uuid4().hex[:12]}",
                    "business_id": business_id,
                    "field": "website",
                    "evidence_summary": f"Website check could not complete ({type(exc).__name__}).",
                    "source_url": website_url,
                    "source_name": "HTTPX Check",
                    "retrieved_at": now,
                }
            )
            db.businesses.update_one(
                {"_id": business_id},
                {"$set": {"last_checked_at": now, "updated_at": now}},
            )

    save_local_snapshot()
    return db.businesses.find_one({"_id": business_id})
