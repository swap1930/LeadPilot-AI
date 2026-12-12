from functools import lru_cache
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env."""

    APP_NAME: str = "LeadPilot AI"
    ENVIRONMENT: str = "development"
    FRONTEND_URL: str = "http://localhost:5173"
    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173"

    MONGODB_URI: str = ""
    MONGODB_DB_NAME: str = "leadpilot_ai"
    LOCAL_DB_PATH: str = "./data/local_db.json"

    JWT_SECRET: str = "dev-leadpilot-secret-key-at-least-32-chars"
    JWT_EXPIRE_MINUTES: int = 1440
    CREDENTIAL_ENCRYPTION_KEY: str = ""

    NOMINATIM_USER_AGENT: str = "LeadPilotAI/1.0 (contact@leadpilot.local)"
    OVERPASS_ENDPOINT: str = "https://overpass-api.de/api/interpreter"
    HTTP_TIMEOUT_SECONDS: int = 15

    HF_API_TOKEN: str = ""
    HF_MODEL_ID: str = "mistralai/Mistral-7B-Instruct-v0.3"

    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""
    GOOGLE_REDIRECT_URI: str = "http://localhost:8000/api/integrations/email/callback"

    WEBHOOK_SECRET: str = "dev-webhook-secret-change-me"
    DEFAULT_NO_RESPONSE_DAYS: int = 5
    ENABLE_SCHEDULER: bool = True

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origins_list(self) -> List[str]:
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
