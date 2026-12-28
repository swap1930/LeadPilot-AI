import logging
from typing import Any, Optional

import httpx

from app.config import get_settings

logger = logging.getLogger(__name__)


def build_business_facts(business: dict[str, Any], contact_points: list[dict[str, Any]]) -> dict[str, Any]:
    """Assemble only verified/observed facts about the business for AI grounding."""
    city = (business.get("location") or {}).get("city") or ""
    area = (business.get("location") or {}).get("area") or ""
    location_label = ", ".join(p for p in (area, city) if p) or business.get("address") or "your area"
    return {
        "name": business.get("name", "Business"),
        "category": business.get("category", "Business"),
        "address": business.get("address", "Not available"),
        "location_label": location_label,
        "website_status": business.get("website_status", "not_checked"),
        "website_url": business.get("website_url"),
        "email": business.get("email"),
        "phone": business.get("phone"),
        "whatsapp": business.get("whatsapp"),
        "social_profiles": business.get("social_profiles") or {},
        "source": business.get("source", "OpenStreetMap"),
        "contact_points_count": len([c for c in contact_points if c.get("value")]),
    }


def generate_business_research_summary(
    business: dict[str, Any],
    contact_points: list[dict[str, Any]],
    evidence: list[dict[str, Any]],
) -> dict[str, Any]:
    """Summarize retrieved evidence and suggest cautious opportunities without inventing facts."""
    facts = build_business_facts(business, contact_points)
    observations: list[str] = [
        f"Listed as {facts['category']} in {facts['location_label']} (source: {facts['source']})."
    ]
    opportunities: list[str] = []

    ws_status = facts["website_status"]
    if ws_status == "website_found" and facts["website_url"]:
        observations.append(f"Public website recorded: {facts['website_url']}.")
        opportunities.append("Review their existing website for mobile usability, conversion flow, or online booking opportunities.")
    elif ws_status == "no_website_found":
        observations.append("Public web check did not find a standalone official website.")
        opportunities.append("Potential fit for an introductory website or digital storefront offer (verify directly before pitching).")
    elif ws_status == "not_checked":
        observations.append("Website status has not been checked beyond directory tags.")
        opportunities.append("Run a public enrichment check to confirm whether an official website exists before outreach.")
    else:
        observations.append("Website check encountered an error and needs a retry.")

    if facts["email"]:
        observations.append(f"Public email found: {facts['email']}.")
    else:
        observations.append("No public email address found yet.")

    if facts["whatsapp"]:
        observations.append("Explicit public WhatsApp contact link found.")
    elif facts["phone"]:
        observations.append(f"Public phone listed ({facts['phone']}); WhatsApp registration is not assumed.")

    socials = [k.title() for k, v in facts["social_profiles"].items() if v]
    if socials:
        observations.append(f"Public social profiles linked: {', '.join(socials)}.")

    return {
        "summary": " ".join(observations),
        "opportunities": opportunities,
        "evidence_count": len(evidence),
        "grounded_on": [ev.get("source_name") for ev in evidence if ev.get("source_name")],
    }


async def _call_huggingface(prompt: str) -> Optional[str]:
    settings = get_settings()
    if not settings.HF_API_TOKEN:
        return None
    url = f"https://api-inference.huggingface.co/models/{settings.HF_MODEL_ID}"
    headers = {"Authorization": f"Bearer {settings.HF_API_TOKEN}"}
    payload = {
        "inputs": prompt,
        "parameters": {"max_new_tokens": 240, "temperature": 0.4, "return_full_text": False},
    }
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
        if isinstance(data, list) and data and isinstance(data[0], dict):
            text = (data[0].get("generated_text") or "").strip()
            return text or None
    except Exception as exc:
        logger.warning("Hugging Face inference failed, falling back to template: %s", exc)
    return None


async def generate_outreach_draft(
    business: dict[str, Any],
    contact_points: list[dict[str, Any]],
    sender_name: str,
    sender_company: str,
    offer_summary: str,
    channel: str = "email",
    tone: str = "professional",
    use_ai: bool = True,
) -> dict[str, str]:
    """Generate a personalized, strictly grounded outreach draft."""
    facts = build_business_facts(business, contact_points)
    offer = offer_summary.strip() or "custom web and digital workflow solutions tailored to local businesses"
    org = sender_company.strip() or sender_name

    # Context sentence strictly grounded in observed status
    if facts["website_status"] == "website_found" and facts["website_url"]:
        context_line = f"I came across {facts['name']} in {facts['location_label']} and saw your listing and website ({facts['website_url']})."
    elif facts["website_status"] == "no_website_found":
        context_line = f"I found {facts['name']} while looking up {facts['category'].lower()} businesses in {facts['location_label']} and noticed no standalone website was listed publicly."
    else:
        context_line = f"I found {facts['name']} in {facts['location_label']} via public business listings."

    subject = f"Quick question for {facts['name']} ({facts['location_label']})"

    if use_ai:
        prompt = (
            "Write a short, respectful, honest outreach message using ONLY the verified facts below. "
            "Do not invent compliments, metrics, or observations. Include a clear opt-out line.\n"
            f"Business Name: {facts['name']}\n"
            f"Category: {facts['category']}\n"
            f"Location: {facts['location_label']}\n"
            f"Verified Website Context: {context_line}\n"
            f"Sender: {sender_name} ({org})\n"
            f"Service Offer: {offer}\n"
            f"Tone: {tone}\n"
            f"Channel: {channel}\n"
        )
        ai_text = await _call_huggingface(prompt)
        if ai_text and facts["name"].lower() in ai_text.lower():
            return {"subject": subject, "content": ai_text, "generator": "huggingface"}

    # Safe deterministic grounded fallback
    if tone == "concise":
        body = (
            f"Hello {facts['name']} team,\n\n"
            f"{context_line} I run {org}, where we help {facts['category'].lower()} businesses with {offer}.\n\n"
            "Would you be open to a brief 10-minute chat this week to see if this could be useful for your team?\n\n"
            f"Best regards,\n{sender_name}\n{org}\n\n"
            "If you prefer not to hear from me again, simply reply 'unsubscribe' and I will remove your contact."
        )
    elif tone == "friendly":
        body = (
            f"Hi {facts['name']} team,\n\n"
            f"Hope your week is going well! {context_line}\n\n"
            f"I'm {sender_name} from {org}. We work with {facts['category'].lower()} teams on {offer}, and I'd love to share a couple of practical ideas if that's on your radar.\n\n"
            "Happy to send over a short overview or hop on a quick call whenever convenient.\n\n"
            f"Warm regards,\n{sender_name}\n{org}\n\n"
            "Reply 'unsubscribe' anytime if you'd rather not receive follow-ups."
        )
    else:
        body = (
            f"Hello {facts['name']} team,\n\n"
            f"{context_line}\n\n"
            f"I am reaching out from {org}. We specialize in {offer} for {facts['category'].lower()} businesses. "
            "If improving your customer reach or digital presence is a priority this quarter, I would welcome a brief conversation.\n\n"
            "Would you be open to connecting for 10 minutes next week?\n\n"
            f"Sincerely,\n{sender_name}\n{org}\n\n"
            "To opt out of future messages, please reply 'unsubscribe'."
        )

    return {"subject": subject, "content": body, "generator": "template_grounded"}


async def generate_follow_up_draft(
    business: dict[str, Any],
    sender_name: str,
    sender_company: str,
    context_note: str = "",
) -> dict[str, str]:
    name = business.get("name", "there")
    org = sender_company.strip() or sender_name
    note_line = f" ({context_note.strip()})" if context_note and context_note.strip() else ""
    subject = f"Following up — {name}"
    body = (
        f"Hello {name} team,\n\n"
        f"Just following up on my previous note{note_line}. I know things get busy, so please let me know if this isn't a priority right now.\n\n"
        "If you'd like to revisit later or chat briefly this week, I'm happy to work around your schedule.\n\n"
        f"Best regards,\n{sender_name}\n{org}\n\n"
        "Reply 'unsubscribe' anytime to opt out."
    )
    return {"subject": subject, "content": body, "generator": "template_grounded"}


def classify_reply_text(content: str) -> str:
    """Suggest an initial reply classification that the user can review and edit."""
    text = content.lower()
    if any(k in text for k in ("unsubscribe", "opt out", "stop emailing", "remove me", "do not contact")):
        return "unsubscribed"
    if any(k in text for k in ("not interested", "no thanks", "no thank you", "pass", "don't need")):
        return "not_interested"
    if any(k in text for k in ("schedule", "call", "meeting", "calendar", "zoom", "meet on", "tuesday", "wednesday", "thursday", "friday", "monday")):
        return "meeting_requested"
    if any(k in text for k in ("interested", "tell me more", "send details", "send info", "share details", "more information", "pricing", "quote", "yes", "sounds good", "let's talk")):
        return "interested"
    return "neutral"
