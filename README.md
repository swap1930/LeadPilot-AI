# LeadPilot AI

**LeadPilot AI** is a search-first business discovery and responsible client outreach platform built from [design.md](./design.md) and [ARCHITECTURE.md](./ARCHITECTURE.md).

## Features Implemented

- **Search-First Discovery (`/search`)**: Search businesses by category and location (or browser geolocation with explicit consent prompt) powered by OpenStreetMap Nominatim + Overpass API. Results stream to the UI as they are found, including when optional contact auto-check is enabled, with an interactive Leaflet + OpenStreetMap map view, saved/recent searches, and pagination.
- **Honest Data & Trust Labelling**: Distinguishes `Website found`, `No website found (checked)`, `Website not checked`, and `Check failed`. Public emails, social links, and explicit WhatsApp links (`wa.me` / `api.whatsapp.com`) are extracted via DDGS + HTTPX + BeautifulSoup without fabricating contacts or assuming generic phone numbers are WhatsApp-enabled.
- **Business Details & Research (`/businesses/:id`)**: Shows contact points with verification badges, sources, timestamps, manual contact correction, source evidence log, and an evidence-backed AI research summary.
- **Prospects & Suppression (`/prospects`)**: Save businesses to your isolated account, add notes/tags, inspect channel eligibility, or exclude contacts (automatically hashed into `suppression_list`).
- **Campaigns & Human-Approved Outreach (`/campaigns`)**: Create campaigns, generate personalized drafts via Hugging Face Inference API (with grounded template fallback), edit and approve them, then send email through configured SMTP to all distinct saved email addresses or open WhatsApp Click to Chat / Instagram profile links for manual sending.
- **Inbox, Follow-ups & Real-Event Analytics (`/inbox`, `/follow-ups`, `/analytics`)**: Search and review conversation threads, classify recorded replies (with automatic opt-out suppression), review the last sent message and channel for prospects with no recorded reply, approve follow-up drafts before sending, and chart real collected events with Recharts. The follow-up wait is temporarily set to one minute for testing; after three sent follow-ups without a recorded reply, prospects move to an unresponsive section and further follow-ups are blocked.
- **Settings & Privacy (`/settings`)**: Configure your profile, outreach defaults, and personal SMTP email delivery, export user data as JSON, or delete your account. SMTP credentials are encrypted and never returned to the frontend. Replies are not automatically synced from SMTP.

---

## Quick Start

### 1. Backend (FastAPI + MongoDB / Local Fallback)

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
copy .env.example .env
# Set MONGODB_URI for MongoDB Atlas in production. The local JSON/mongomock fallback is for development only.
.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```

Run backend automated tests:

```powershell
cd backend
.venv\Scripts\python.exe -m pytest -v
```

To send email directly from Composer, enter your SMTP host, port, username, password, sender address, and TLS option in **Settings**. Credentials are encrypted in storage, and changing other email settings does not require re-entering the saved password. A system SMTP configuration in `backend/.env` remains available as a fallback until you save personal settings. Use either implicit TLS (commonly port 465) or STARTTLS (commonly port 587), not both. Email requires draft approval and is sent only to the prospect's saved email address. WhatsApp and Instagram continue to open manual-send flows.

### 2. Frontend (React + Vite + Tailwind)

```powershell
cd frontend
npm install
copy .env.example .env
npm run dev
```

Open `http://localhost:5173`, sign up for an account, and start searching on `/search`.

For Vercel deployments, configure `MONGODB_URI` and `MONGODB_DB_NAME` in the backend project's environment variables. Set `MONGODB_URI` to the MongoDB Atlas connection string; the backend accepts the complete `mongodb+srv://` or `mongodb://` URI and can add `mongodb+srv://` when given an Atlas `.mongodb.net` hostname without a scheme. Do not include surrounding quotes. Also set `CORS_ORIGINS` to include the exact frontend origin (for example, `https://leadpilot-ai-lemon.vercel.app`). Serverless deployments should use MongoDB Atlas rather than the local JSON/mongomock fallback.
