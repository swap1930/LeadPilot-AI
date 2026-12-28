import secrets
import uuid
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.config import get_settings
from app.db import get_db, save_local_snapshot
from app.schemas import (
    LoginRequest,
    PasswordResetConfirmRequest,
    PasswordResetRequest,
    SMTPSettingsUpdate,
    SignupRequest,
    UserProfileUpdate,
)
from app.security import (
    create_access_token,
    encrypt_secret,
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

    settings_obj["profile_saved"] = True
    updates["settings"] = settings_obj
    db.users.update_one({"_id": current_user["_id"]}, {"$set": updates})
    save_local_snapshot()
    updated = db.users.find_one({"_id": current_user["_id"]})
    return {"user": _serialize_user(updated)}


@router.get("/api/settings/email")
def get_email_settings(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    db = get_db()
    connection = db.channel_connections.find_one(
        {"user_id": current_user["_id"], "channel": "email"}
    )
    is_smtp = bool(connection and connection.get("provider") == "smtp")
    smtp = (connection or {}).get("smtp") or {} if is_smtp else {}
    settings = get_settings()
    system_default_available = all(
        value.strip()
        for value in (
            settings.SMTP_HOST,
            settings.SMTP_USERNAME,
            settings.SMTP_PASSWORD,
            settings.SMTP_FROM_EMAIL,
        )
    )
    return {
        "email_settings": {
            "configured": is_smtp,
            "system_default_available": system_default_available,
            "host": smtp.get("host", ""),
            "port": smtp.get("port", 587),
            "username": smtp.get("username", ""),
            "from_email": smtp.get("from_email", ""),
            "from_name": smtp.get("from_name", ""),
            "use_ssl": smtp.get("use_ssl", False),
            "use_starttls": smtp.get("use_starttls", True),
        }
    }


@router.put("/api/settings/email")
def update_email_settings(
    payload: SMTPSettingsUpdate,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    db = get_db()
    connection_filter = {
        "user_id": current_user["_id"],
        "channel": "email",
    }
    existing = db.channel_connections.find_one(connection_filter)
    if existing and existing.get("provider") != "smtp":
        existing = None
    password = payload.password or ""
    if not existing and not password:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Enter an SMTP password to save your email settings.",
        )
    if payload.use_ssl and payload.use_starttls:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose SSL or STARTTLS; both cannot be enabled together.",
        )
    host = payload.host.strip()
    username = payload.username.strip()
    from_name = payload.from_name.strip()
    if not host or not username or not from_name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="SMTP host, username, and sender name cannot be blank.",
        )

    smtp = {
        "host": host,
        "port": payload.port,
        "username": username,
        "password_encrypted": encrypt_secret(password) if password else existing["smtp"]["password_encrypted"],
        "from_email": str(payload.from_email).strip(),
        "from_name": from_name,
        "use_ssl": payload.use_ssl,
        "use_starttls": payload.use_starttls,
    }

    db.channel_connections.update_one(
        connection_filter,
        {
            "$set": {
                "provider": "smtp",
                "connection_status": "configured",
                "smtp": smtp,
                "updated_at": utc_now(),
            },
            "$setOnInsert": {
                "_id": f"conn_{current_user['_id']}_email",
                "user_id": current_user["_id"],
                "channel": "email",
                "created_at": utc_now(),
            },
        },
        upsert=True,
    )
    save_local_snapshot()
    return get_email_settings(current_user)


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
