import logging
import uuid
from typing import Optional

from apscheduler.schedulers.background import BackgroundScheduler

from app.config import get_settings
from app.db import get_db, save_local_snapshot
from app.security import utc_now
from app.services.tracking_service import compute_follow_ups_due

logger = logging.getLogger(__name__)

_scheduler: Optional[BackgroundScheduler] = None


def run_follow_up_scan_job() -> None:
    """Periodic background job that evaluates follow-ups due across users without requiring open browser tabs."""
    try:
        db = get_db()
        users = list(db.users.find({}, {"_id": 1}))
        now = utc_now()
        due_total = 0
        for u in users:
            due_items = compute_follow_ups_due(db, u["_id"])
            due_total += sum(1 for item in due_items if item["is_due"] and not item["is_exhausted"])
            for item in due_items:
                if not item["is_due"] or item["is_exhausted"]:
                    continue
                existing_act = db.activities.find_one(
                    {
                        "user_id": u["_id"],
                        "prospect_id": item["prospect_id"],
                        "activity_type": "follow_up_due",
                    }
                )
                if not existing_act:
                    db.activities.insert_one(
                        {
                            "_id": f"act_{uuid.uuid4().hex[:12]}",
                            "user_id": u["_id"],
                            "prospect_id": item["prospect_id"],
                            "campaign_id": item.get("campaign_id"),
                            "activity_type": "follow_up_due",
                            "details": {"due_at": item["due_at"].isoformat(), "channel": item["channel"]},
                            "created_at": now,
                        }
                    )
        if users:
            save_local_snapshot()
        logger.debug("Follow-up scan job completed: %d due items across %d users", due_total, len(users))
    except Exception as exc:
        logger.warning("Scheduled follow-up scan error: %s", exc)


def start_scheduler() -> None:
    global _scheduler
    settings = get_settings()
    if not settings.ENABLE_SCHEDULER or settings.ENVIRONMENT == "test":
        return
    if _scheduler is not None and _scheduler.running:
        return
    _scheduler = BackgroundScheduler(daemon=True)
    _scheduler.add_job(run_follow_up_scan_job, "interval", minutes=15, id="follow_up_scan", replace_existing=True)
    _scheduler.start()
    logger.info("APScheduler background worker started")


def stop_scheduler() -> None:
    global _scheduler
    if _scheduler is not None:
        _scheduler.shutdown(wait=False)
        _scheduler = None
