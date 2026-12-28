import secrets
import uuid
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.db import get_db, save_local_snapshot
from app.schemas import (
    LoginRequest,
    PasswordResetConfirmRequest,
    PasswordResetRequest,
    SignupRequest,
    UserProfileUpdate,
)
from app.security import (
    create_access_token,
    ensure_utc,
    get_current_user,
    hash_password,
    utc_now,
    verify_password,
)

router = APIRouter(tags=["Authentication & Account"])


def _serialize_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": user["_id"],
        "name": user["name"],
        "email": user["email"],
        "settings": user.get("settings") or {},
        "created_at": user.get("created_at"),
    }


@router.post("/api/auth/signup", status_code=status.HTTP_201_CREATED)
def signup(payload: SignupRequest) -> dict[str, Any]:
    db = get_db()
    email = payload.email.strip().lower()
    if db.users.find_one({"email": email}):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An account with this email already exists.")

    now = utc_now()
    user_id = f"usr_{uuid.uuid4().hex[:12]}"
    user_doc = {
        "_id": user_id,
        "name": payload.name.strip(),
        "email": email,
        "password_hash": hash_password(payload.password),
        "settings": {
            "company_name": "",
            "service_offer": "",
            "default_no_response_days": 5,
            "ai_provider": "huggingface",
        },
        "created_at": now,
        "updated_at": now,
    }
    db.users.insert_one(user_doc)
    save_local_snapshot()
    token = create_access_token(user_id=user_id, email=email)
    return {"access_token": token, "token_type": "bearer", "user": _serialize_user(user_doc)}


@router.post("/api/auth/login")
def login(payload: LoginRequest) -> dict[str, Any]:
    db = get_db()
    email = payload.email.strip().lower()
    user = db.users.find_one({"email": email})
    if not user or not verify_password(payload.password, user.get("password_hash", "")):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")

    token = create_access_token(user_id=user["_id"], email=email)
    return {"access_token": token, "token_type": "bearer", "user": _serialize_user(user)}


@router.post("/api/auth/logout")
def logout(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, str]:
    return {"status": "logged_out", "user_id": current_user["_id"]}


@router.get("/api/auth/me")
def get_me(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return {"user": _serialize_user(current_user)}


@router.post("/api/auth/password-reset/request")
def request_password_reset(payload: PasswordResetRequest) -> dict[str, Any]:
    db = get_db()
    email = payload.email.strip().lower()
    user = db.users.find_one({"email": email})
    if not user:
        # Do not leak account existence
        return {"message": "If an account exists for that email, a reset token has been generated."}
    reset_token = secrets.token_urlsafe(24)
    db.users.update_one(
        {"_id": user["_id"]},
        {
            "$set": {
                "password_reset_token": reset_token,
                "password_reset_expires": utc_now() + timedelta(minutes=30),
                "updated_at": utc_now(),
            }
        },
    )
    save_local_snapshot()
    # In local dev without an outbound transactional email server configured, return confirmation note
    return {
        "message": "Password reset token generated. Production email delivery must be configured to send reset links.",
        "dev_reset_token": reset_token,
    }


@router.post("/api/auth/password-reset/confirm")
def confirm_password_reset(payload: PasswordResetConfirmRequest) -> dict[str, str]:
    db = get_db()
    user = db.users.find_one({"password_reset_token": payload.reset_token})
    if not user:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid password reset token.")
    expires = user.get("password_reset_expires")
    if not expires or ensure_utc(expires) < utc_now():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Password reset token has expired.")
    db.users.update_one(
        {"_id": user["_id"]},
        {
            "$set": {"password_hash": hash_password(payload.new_password), "updated_at": utc_now()},
            "$unset": {"password_reset_token": "", "password_reset_expires": ""},
        },
    )
    save_local_snapshot()
    return {"status": "password_updated"}


@router.patch("/api/settings/profile")
def update_profile(
    payload: UserProfileUpdate,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    updates: dict[str, Any] = {"updated_at": utc_now()}
    settings_obj = dict(current_user.get("settings") or {})
    settings_obj.pop("auto_reply_enabled", None)

    if payload.name is not None:
        updates["name"] = payload.name.strip()
    if payload.company_name is not None:
        settings_obj["company_name"] = payload.company_name.strip()
    if payload.service_offer is not None:
        settings_obj["service_offer"] = payload.service_offer.strip()
    if payload.default_no_response_days is not None:
        settings_obj["default_no_response_days"] = payload.default_no_response_days
    if payload.ai_provider is not None:
        settings_obj["ai_provider"] = payload.ai_provider
    if payload.whatsapp_number is not None:
        settings_obj["whatsapp_number"] = payload.whatsapp_number.strip()
    if payload.instagram_username is not None:
        settings_obj["instagram_username"] = payload.instagram_username.strip().lstrip("@")

    updates["settings"] = settings_obj
    db.users.update_one({"_id": current_user["_id"]}, {"$set": updates})
    save_local_snapshot()
    updated = db.users.find_one({"_id": current_user["_id"]})
    return {"user": _serialize_user(updated)}


@router.get("/api/settings/export")
def export_user_data(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    uid = current_user["_id"]
    return {
        "exported_at": utc_now(),
        "user": _serialize_user(current_user),
        "saved_searches": list(db.saved_searches.find({"user_id": uid})),
        "prospects": list(db.prospects.find({"user_id": uid})),
        "campaigns": list(db.campaigns.find({"user_id": uid})),
        "messages": list(db.messages.find({"user_id": uid})),
        "activities": list(db.activities.find({"user_id": uid})),
        "suppression_list": list(db.suppression_list.find({"user_id": uid})),
    }


@router.delete("/api/settings/account")
def delete_account(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, str]:
    db = get_db()
    uid = current_user["_id"]
    for col in (
        "saved_searches",
        "prospects",
        "campaigns",
        "campaign_prospects",
        "messages",
        "activities",
        "channel_connections",
        "suppression_list",
        "automation_jobs",
    ):
        db[col].delete_many({"user_id": uid})
    db.users.delete_one({"_id": uid})
    save_local_snapshot()
    return {"status": "account_deleted"}
