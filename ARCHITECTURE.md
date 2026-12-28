# LeadPilot AI — System Architecture & Technical Specification

This document translates [design.md](./design.md) into the concrete system architecture, database schema, API contracts, and operational invariants implemented in this repository.

---

## 1. Architecture Overview

LeadPilot AI follows a **search-first**, multi-tenant (per-user isolated) architecture:

```text
React + Vite + Tailwind + Leaflet + Recharts (frontend/)
        │  HTTPS / REST (JSON + JWT Bearer Auth)
        ▼
FastAPI Backend (backend/app/)
  ├── routers/          Auth, Search, Businesses, Prospects, Campaigns, Outreach, Inbox, Follow-ups, Analytics, Settings, Webhooks
  ├── services/
  │     ├── auth_service.py         Password hashing (PBKDF2/bcrypt), JWT tokens, user isolation
  │     ├── discovery_service.py    Nominatim geocoding + Overpass API business search + normalization/dedup
  │     ├── enrichment_service.py   DDGS web search + HTTPX & BeautifulSoup public contact/social extraction
  │     ├── ai_service.py           Hugging Face Inference API + grounded deterministic template fallback
  │     ├── outreach_service.py     Prospect contact selection and suppression checks
  │     ├── tracking_service.py     Timelines, reply classification, follow-up calculation, real-event analytics
  │     └── scheduler.py            APScheduler background worker (follow-up due checks, refresh tasks)
  └── db.py             MongoDB Atlas (PyMongo) with automatic local JSON-backed / mongomock fallback
```

---

## 2. Core Data Integrity & Trust Invariants

1. **Honest Status Representation**:
   - `website_status`: `"website_found"` | `"no_website_found"` | `"not_checked"` | `"check_failed"`
   - Contact points (`email`, `phone`, `whatsapp`, `instagram`, `facebook`, `linkedin`, `website`): each carries `verification_status` (`"verified"`, `"unverified"`, `"not_found"`, `"not_checked"`, `"unavailable"`), `confidence` (`0.0..1.0`), `public_source`, `source_url`, and `last_checked_at`.
   - A generic `phone` number is **never** automatically marked as verified WhatsApp availability; WhatsApp is marked `"verified"` / available only when an explicit `wa.me/` or `api.whatsapp.com` link or explicit WhatsApp listing is discovered on a public source.
2. **Human-in-the-Loop Outreach Gate**:
   - Outbound messages are created in `"draft"` or `"awaiting_approval"` state.
   - Email drafts require approval and are delivered by the backend through the user's encrypted SMTP settings, falling back to server SMTP settings when the user has not configured email. WhatsApp and Instagram are manual channel links; the user sends there and confirms in LeadPilot. Follow-ups are limited to three sends without a recorded reply; exhausted prospects are displayed as unresponsive but are not automatically classified as not interested.
3. **User Data Isolation**:
   - All user-owned documents (`prospects`, `saved_searches`, `campaigns`, `campaign_prospects`, `messages`, `activities`, `channel_connections`, `suppression_list`, `automation_jobs`) carry `user_id` and every read/write query filters by the authenticated `user_id`.
4. **Suppression & Duplicate-Send Protection**:
   - Opt-outs and exclusions write a SHA-256 hash (`contact_value_hash`) to `suppression_list` scoped by `(user_id, channel)`.
   - Draft eligibility and send confirmation check `suppression_list` and prior outbound messages for `(user_id, prospect_id, campaign_id, channel)`.
5. **No Fake Channel Metrics**:
   - Analytics (`GET /api/analytics/overview`) aggregates strictly from stored `businesses`, `prospects`, `messages`, and `activities` records. Unreliable metrics (such as email open/read rates when uninstrumented) are not fabricated.
6. **Campaign Membership & History**:
   - Removing a business from a campaign only removes its membership; deleting a campaign removes its memberships. Saved prospects remain intact, and related messages/activity history is retained but detached from the campaign.

---

## 3. MongoDB Collections & Indexes

| Collection | Key Fields | Indexes |
|---|---|---|
| `users` | `_id, name, email, password_hash, settings, created_at, updated_at` | `email` (unique) |
| `businesses` | `_id, normalized_name, name, category, address, location, geo, phone, website_url, website_status, rating, review_count, social_profiles, provider_ids, source, last_checked_at` | `(normalized_name, location.city)`, `provider_ids.osm_id` |
| `contact_points` | `_id, business_id, type, value, public_source, source_url, verification_status, confidence, last_checked_at` | `(business_id, type)` |
| `research_evidence` | `_id, business_id, field, evidence_summary, source_url, source_name, retrieved_at` | `business_id` |
| `saved_searches` | `_id, user_id, business_type, location, filters, result_business_ids, result_count, is_saved, created_at` | `(user_id, created_at)` |
| `prospects` | `_id, user_id, business_id, status, tags, notes, relevance_score, outreach_eligibility, excluded, created_at, updated_at` | `(user_id, business_id)` (unique) |
| `campaigns` | `_id, user_id, name, channel, status, offer_summary, follow_up_wait_days, created_at, updated_at` | `(user_id, created_at)` |
| `campaign_prospects` | `_id, user_id, campaign_id, prospect_id, status, added_at` | `(campaign_id, prospect_id)` (unique) |
| `messages` | `_id, user_id, campaign_id, prospect_id, channel, direction, subject, content, status, classification, provider_message_id, idempotency_key, error_reason, approved_at, sent_at, delivered_at, created_at` | `(user_id, campaign_id)`, `(user_id, prospect_id)`, `idempotency_key` |
| `activities` | `_id, user_id, prospect_id, campaign_id, activity_type, details, created_at` | `(user_id, prospect_id, created_at)` |
| `channel_connections` | `_id, user_id, channel, provider, connection_status, encrypted_tokens, smtp (SMTP fields and encrypted password), created_at, updated_at` | `(user_id, channel)` (unique) |
| `suppression_list` | `_id, user_id, channel, contact_value_hash, reason, created_at` | `(user_id, channel, contact_value_hash)` (unique) |
| `automation_jobs` | `_id, user_id, job_type, payload, status, run_at, attempts, last_error, created_at` | `(status, run_at)` |

---

## 4. Environment Configuration

Copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env`:

- `MONGODB_URI`: MongoDB Atlas connection string. If omitted, backend starts in local persistent file/mongomock mode (`backend/data/local_db.json`) so development and tests work out of the box.
- `JWT_SECRET`: Secret key for signing session tokens.
- `HF_API_TOKEN` & `HF_MODEL_ID`: Optional Hugging Face Inference API credentials for AI drafting/classification. Falls back cleanly to evidence-grounded templates when not configured.
- `WEBHOOK_SECRET`: HMAC secret for verifying incoming webhook events.

Users configure their personal SMTP host, port, username, password, sender address/name, and TLS mode in Settings. Passwords are encrypted in `channel_connections` and never returned to the frontend. The backend environment SMTP configuration remains a fallback for users without personal settings. Set a stable `CREDENTIAL_ENCRYPTION_KEY` in deployments and keep it unchanged while credentials encrypted with it remain stored. Email is sent only after approval. WhatsApp uses Click to Chat; Instagram opens the prospect's profile and copies the prepared message for manual sending. Replies are not automatically synced from SMTP; follow-up calculations use inbound messages recorded in the system.

The signed webhook endpoint remains available for external provider events tied to messages that have a provider message ID. SMTP delivery does not provide an inbox sync mechanism.
