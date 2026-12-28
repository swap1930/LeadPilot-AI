import json
import logging
import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import mongomock
from pymongo import ASCENDING, DESCENDING, MongoClient

from app.config import get_settings

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_client: Optional[Any] = None
_db: Optional[Any] = None
_is_local_mock: bool = False

COLLECTIONS = [
    "users",
    "businesses",
    "contact_points",
    "research_evidence",
    "saved_searches",
    "prospects",
    "campaigns",
    "campaign_prospects",
    "messages",
    "activities",
    "channel_connections",
    "suppression_list",
    "automation_jobs",
]


def _json_default(obj: Any) -> Any:
    if isinstance(obj, datetime):
        return {"__datetime__": obj.isoformat()}
    return str(obj)


def _json_object_hook(obj: dict[str, Any]) -> Any:
    if "__datetime__" in obj:
        dt = datetime.fromisoformat(obj["__datetime__"])
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    return obj


def _ensure_indexes(db: Any) -> None:
    db.users.create_index([("email", ASCENDING)], unique=True)
    db.businesses.create_index([("normalized_name", ASCENDING), ("location.city", ASCENDING)])
    db.businesses.create_index([("provider_ids.osm_id", ASCENDING)])
    db.contact_points.create_index([("business_id", ASCENDING), ("type", ASCENDING)])
    db.research_evidence.create_index([("business_id", ASCENDING)])
    db.saved_searches.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
    db.prospects.create_index([("user_id", ASCENDING), ("business_id", ASCENDING)], unique=True)
    db.campaigns.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
    db.campaign_prospects.create_index([("campaign_id", ASCENDING), ("prospect_id", ASCENDING)], unique=True)
    db.messages.create_index([("user_id", ASCENDING), ("campaign_id", ASCENDING)])
    db.messages.create_index([("user_id", ASCENDING), ("prospect_id", ASCENDING)])
    db.messages.create_index([("idempotency_key", ASCENDING)])
    db.activities.create_index([("user_id", ASCENDING), ("prospect_id", ASCENDING), ("created_at", DESCENDING)])
    db.channel_connections.create_index([("user_id", ASCENDING), ("channel", ASCENDING)], unique=True)
    db.suppression_list.create_index(
        [("user_id", ASCENDING), ("channel", ASCENDING), ("contact_value_hash", ASCENDING)],
        unique=True,
    )
    db.automation_jobs.create_index([("status", ASCENDING), ("run_at", ASCENDING)])


def _normalize_mongodb_uri(uri: str) -> str:
    normalized_uri = uri.strip()
    if normalized_uri.upper().startswith("MONGODB_URI="):
        normalized_uri = normalized_uri.split("=", 1)[1].strip()
    if len(normalized_uri) >= 2 and normalized_uri[0] == normalized_uri[-1] and normalized_uri[0] in {"'", '"'}:
        normalized_uri = normalized_uri[1:-1].strip()
    if normalized_uri.startswith(("mongodb://", "mongodb+srv://")):
        return normalized_uri
    if ".mongodb.net" in normalized_uri and "://" not in normalized_uri:
        return f"mongodb+srv://{normalized_uri}"
    raise ValueError(
        "Invalid MONGODB_URI. Set it to the full MongoDB Atlas connection string, "
        "beginning with 'mongodb+srv://' or 'mongodb://'."
    )


def load_local_snapshot(db: Any, path: str) -> None:
    file_path = Path(path)
    if not file_path.exists():
        return
    try:
        raw = file_path.read_text(encoding="utf-8")
        if not raw.strip():
            return
        payload = json.loads(raw, object_hook=_json_object_hook)
        for name in COLLECTIONS:
            docs = payload.get(name, [])
            if docs:
                db[name].insert_many(docs)
        logger.info("Loaded local database snapshot from %s", file_path)
    except Exception as exc:
        logger.warning("Failed to load local snapshot %s: %s", path, exc)


def save_local_snapshot() -> None:
    if not _is_local_mock or _db is None:
        return
    settings = get_settings()
    if settings.ENVIRONMENT == "test":
        return
    file_path = Path(settings.LOCAL_DB_PATH)
    file_path.parent.mkdir(parents=True, exist_ok=True)
    with _lock:
        data = {name: list(_db[name].find({})) for name in COLLECTIONS}
        file_path.write_text(
            json.dumps(data, default=_json_default, indent=2),
            encoding="utf-8",
        )


def init_db(force_mock: bool = False) -> Any:
    global _client, _db, _is_local_mock
    settings = get_settings()
    with _lock:
        if _db is not None and not force_mock:
            return _db
        if settings.MONGODB_URI and not force_mock:
            mongodb_uri = _normalize_mongodb_uri(settings.MONGODB_URI)
            _client = MongoClient(mongodb_uri, serverSelectionTimeoutMS=5000)
            _client.admin.command("ping")
            _db = _client[settings.MONGODB_DB_NAME]
            _is_local_mock = False
            logger.info("Connected to MongoDB Atlas database '%s'", settings.MONGODB_DB_NAME)
        else:
            _client = mongomock.MongoClient()
            _db = _client[settings.MONGODB_DB_NAME]
            _is_local_mock = True
            if settings.ENVIRONMENT != "test" and not force_mock:
                load_local_snapshot(_db, settings.LOCAL_DB_PATH)
            logger.info("Using local mongomock database (persistence=%s)", settings.LOCAL_DB_PATH)
        _ensure_indexes(_db)
        return _db


def get_db() -> Any:
    if _db is None:
        return init_db()
    return _db


def reset_db_for_tests() -> Any:
    global _client, _db, _is_local_mock
    os.environ["ENVIRONMENT"] = "test"
    get_settings.cache_clear()
    _client = None
    _db = None
    _is_local_mock = True
    return init_db(force_mock=True)


def close_db() -> None:
    global _client, _db
    if _is_local_mock:
        save_local_snapshot()
    if _client is not None:
        _client.close()
    _client = None
    _db = None
