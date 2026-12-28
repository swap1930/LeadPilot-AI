import smtplib
import ssl
from email.message import EmailMessage
from email.headerregistry import Address
from email.utils import make_msgid
from typing import Any

from cryptography.fernet import InvalidToken

from app.config import Settings
from app.security import decrypt_secret
from app.services.outreach_service import normalize_email_recipients


class SMTPNotConfiguredError(Exception):
    pass


class SMTPDeliveryError(Exception):
    pass


def ensure_smtp_configured(settings: Settings) -> None:
    required = {
        "SMTP_HOST": settings.SMTP_HOST,
        "SMTP_USERNAME": settings.SMTP_USERNAME,
        "SMTP_PASSWORD": settings.SMTP_PASSWORD,
        "SMTP_FROM_EMAIL": settings.SMTP_FROM_EMAIL,
    }
    missing = [key for key, value in required.items() if not value.strip()]
    if missing:
        raise SMTPNotConfiguredError(
            f"SMTP email sending is not configured. Missing: {', '.join(missing)}. "
            "Save your SMTP details in Settings or ask your administrator to configure a server default."
        )
    if settings.SMTP_USE_SSL and settings.SMTP_USE_STARTTLS:
        raise SMTPNotConfiguredError(
            "SMTP_USE_SSL and SMTP_USE_STARTTLS cannot both be enabled."
        )


def get_smtp_settings_for_user(db: Any, user_id: str, defaults: Settings) -> Settings:
    connection = db.channel_connections.find_one(
        {"user_id": user_id, "channel": "email", "provider": "smtp"}
    )
    if not connection:
        return defaults

    smtp = connection.get("smtp") or {}
    try:
        password = decrypt_secret(smtp["password_encrypted"])
    except (InvalidToken, KeyError) as exc:
        raise SMTPNotConfiguredError(
            "Saved SMTP credentials could not be decrypted. Re-save your email settings."
        ) from exc

    return defaults.model_copy(
        update={
            "SMTP_HOST": smtp["host"],
            "SMTP_PORT": smtp["port"],
            "SMTP_USERNAME": smtp["username"],
            "SMTP_PASSWORD": password,
            "SMTP_FROM_EMAIL": smtp["from_email"],
            "SMTP_FROM_NAME": smtp["from_name"],
            "SMTP_USE_SSL": smtp["use_ssl"],
            "SMTP_USE_STARTTLS": smtp["use_starttls"],
        }
    )


def send_email(to_email: str, subject: str, content: str, settings: Settings) -> str:
    ensure_smtp_configured(settings)
    if "\r" in subject or "\n" in subject:
        raise SMTPDeliveryError("Email subject contains invalid line breaks.")

    message = EmailMessage()
    try:
        recipients = normalize_email_recipients(to_email)
        if not recipients:
            raise ValueError("No email recipient provided.")
        recipient_addresses = [Address(addr_spec=recipient) for recipient in recipients]
        message["From"] = Address(
            display_name=settings.SMTP_FROM_NAME,
            addr_spec=settings.SMTP_FROM_EMAIL,
        )
        message["To"] = ", ".join(str(address) for address in recipient_addresses)
    except ValueError as exc:
        raise SMTPDeliveryError("The configured sender or prospect email address is invalid.") from exc
    message["Subject"] = subject
    message_id = make_msgid()
    message["Message-ID"] = message_id
    message.set_content(content)

    context = ssl.create_default_context()

    try:
        if settings.SMTP_USE_SSL:
            connection = smtplib.SMTP_SSL(
                settings.SMTP_HOST,
                settings.SMTP_PORT,
                timeout=settings.SMTP_TIMEOUT_SECONDS,
                context=context,
            )
        else:
            connection = smtplib.SMTP(
                settings.SMTP_HOST,
                settings.SMTP_PORT,
                timeout=settings.SMTP_TIMEOUT_SECONDS,
            )

        with connection as server:
            if settings.SMTP_USE_STARTTLS:
                server.ehlo()
                server.starttls(context=context)
                server.ehlo()
            server.login(settings.SMTP_USERNAME, settings.SMTP_PASSWORD)
            refused = server.send_message(message, to_addrs=recipients)
            if refused:
                raise smtplib.SMTPRecipientsRefused(refused)
    except smtplib.SMTPAuthenticationError as exc:
        raise SMTPDeliveryError("SMTP authentication failed; check the configured credentials.") from exc
    except smtplib.SMTPRecipientsRefused as exc:
        raise SMTPDeliveryError("The SMTP server rejected the recipient address.") from exc
    except (smtplib.SMTPException, OSError) as exc:
        raise SMTPDeliveryError(
            "The SMTP server did not confirm delivery. Check the server settings and recipient address before retrying."
        ) from exc

    return message_id
