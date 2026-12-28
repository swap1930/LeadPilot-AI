from datetime import datetime
from typing import Any, Literal, Optional
from pydantic import BaseModel, EmailStr, Field

WebsiteStatus = Literal[
    "website_found",
    "no_website_found",
    "not_checked",
    "check_failed",
]

VerificationStatus = Literal[
    "verified",
    "unverified",
    "not_found",
    "not_checked",
    "unavailable",
]

ChannelType = Literal["email", "whatsapp", "instagram"]

MessageStatus = Literal[
    "draft",
    "awaiting_approval",
    "approved",
    "queued",
    "sent",
    "delivered",
    "failed",
    "bounced",
    "reply_received",
]

ReplyClassification = Literal[
    "interested",
    "not_interested",
    "no_response",
    "follow_up_due",
    "meeting_requested",
    "converted",
    "unsubscribed",
    "neutral",
]


# --- Auth ---
class SignupRequest(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class PasswordResetRequest(BaseModel):
    email: EmailStr


class PasswordResetConfirmRequest(BaseModel):
    reset_token: str = Field(min_length=6)
    new_password: str = Field(min_length=8, max_length=128)


class UserProfileUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=100)
    company_name: Optional[str] = Field(default=None, max_length=120)
    service_offer: Optional[str] = Field(default=None, max_length=400)
    default_no_response_days: Optional[int] = Field(default=None, ge=1, le=30)
    ai_provider: Optional[Literal["huggingface", "template"]] = None
    whatsapp_number: Optional[str] = Field(default=None, max_length=30)
    instagram_username: Optional[str] = Field(default=None, max_length=50)


class SMTPSettingsUpdate(BaseModel):
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(ge=1, le=65535)
    username: str = Field(min_length=1, max_length=254)
    password: Optional[str] = Field(default=None, max_length=1024)
    from_email: EmailStr
    from_name: str = Field(min_length=1, max_length=100)
    use_ssl: bool = False
    use_starttls: bool = True


# --- Discovery & Search ---
class SearchFilters(BaseModel):
    website_filter: Optional[Literal["all", "has_website", "no_website_verified"]] = "all"
    has_email: Optional[bool] = False
    has_phone: Optional[bool] = False
    min_rating: Optional[float] = Field(default=None, ge=0.0, le=5.0)
    enrich_contacts: Optional[bool] = False


class BusinessSearchRequest(BaseModel):
    business_type: str = Field(min_length=2, max_length=80)
    location: Optional[str] = Field(default="", max_length=120)
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    radius_meters: int = Field(default=5000, ge=500, le=50000)
    page: int = Field(default=1, ge=1, le=20)
    page_size: int = Field(default=20, ge=1, le=50)
    save_search: bool = False
    filters: SearchFilters = Field(default_factory=SearchFilters)


class ContactCorrectionRequest(BaseModel):
    type: Literal["email", "phone", "whatsapp", "instagram", "facebook", "linkedin", "website"]
    value: Optional[str] = Field(default=None, max_length=300)
    verification_status: VerificationStatus = "unverified"
    note: Optional[str] = Field(default=None, max_length=300)


# --- Prospects ---
class ProspectCreateRequest(BaseModel):
    business_id: str
    tags: list[str] = Field(default_factory=list)
    notes: str = Field(default="", max_length=2000)
    relevance_score: Optional[float] = Field(default=None, ge=0.0, le=100.0)


class ProspectUpdateRequest(BaseModel):
    status: Optional[Literal[
        "new",
        "relevant",
        "not_relevant",
        "contacted",
        "interested",
        "not_interested",
        "converted",
        "excluded",
    ]] = None
    tags: Optional[list[str]] = None
    notes: Optional[str] = Field(default=None, max_length=2000)
    relevance_score: Optional[float] = Field(default=None, ge=0.0, le=100.0)


class ProspectExcludeRequest(BaseModel):
    channel: Optional[ChannelType] = None
    reason: str = Field(default="User excluded from outreach", max_length=300)


# --- Campaigns & Outreach ---
class CampaignCreateRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    channel: ChannelType = "email"
    offer_summary: str = Field(default="", max_length=500)
    follow_up_wait_days: int = Field(default=5, ge=1, le=30)
    prospect_ids: list[str] = Field(default_factory=list)


class CampaignAddProspectsRequest(BaseModel):
    prospect_ids: list[str] = Field(min_length=1)


class OutreachDraftRequest(BaseModel):
    campaign_id: Optional[str] = None
    prospect_id: str
    channel: ChannelType = "email"
    offer_summary: Optional[str] = Field(default="", max_length=500)
    tone: Literal["professional", "friendly", "concise"] = "professional"
    use_ai: bool = True


class OutreachUpdateDraftRequest(BaseModel):
    subject: Optional[str] = Field(default=None, max_length=200)
    content: str = Field(min_length=5, max_length=5000)


# --- Inbox & Follow-ups ---
class MessageClassificationRequest(BaseModel):
    classification: ReplyClassification
    notes: Optional[str] = Field(default=None, max_length=500)


class InboundReplyRecordRequest(BaseModel):
    prospect_id: str
    campaign_id: Optional[str] = None
    channel: ChannelType = "email"
    content: str = Field(min_length=1, max_length=5000)


class InboxConversationDeleteRequest(BaseModel):
    prospect_id: str
    channel: ChannelType
    thread_id: Optional[str] = None


class FollowUpDraftRequest(BaseModel):
    prospect_id: str
    campaign_id: Optional[str] = None
    channel: ChannelType = "email"
    context_note: Optional[str] = Field(default="", max_length=500)


class FollowUpActionRequest(BaseModel):
    snooze_days: Optional[int] = Field(default=None, ge=1, le=30)


# --- Integrations & Webhooks ---
class WebhookEventPayload(BaseModel):
    event_id: str
    provider_message_id: Optional[str] = None
    event_type: Literal["delivered", "bounced", "failed", "reply_received", "unsubscribed"]
    prospect_email: Optional[str] = None
    content: Optional[str] = None
    error_reason: Optional[str] = None
    occurred_at: Optional[datetime] = None
    metadata: dict[str, Any] = Field(default_factory=dict)
