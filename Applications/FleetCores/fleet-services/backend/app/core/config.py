import json
from typing import Annotated, List, Optional
from urllib.parse import quote_plus, urlsplit
from pydantic import AliasChoices, BeforeValidator, Field, computed_field, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict



def _split_list(value):
    """Env lists are comma-separated (a JSON array is also accepted)."""
    if isinstance(value, str):
        value = value.strip()
        if value.startswith("["):
            return json.loads(value)
        return [item.strip() for item in value.split(",") if item.strip()]
    return value


EnvList = Annotated[List[str], NoDecode, BeforeValidator(_split_list)]


class Settings(BaseSettings):
    # Secrets come only from the process environment, injected by `infisical run`
    # (see CmdHelper/setup/with-infisical.sh). No .env files are read.
    model_config = SettingsConfigDict(extra="ignore")

    # Core Application
    PROJECT_NAME: str = "Zolexora FleetCores API"
    # Fail closed: anything other than development/test is treated as production.
    ENVIRONMENT: str = Field(default="production", validation_alias="NODE_ENV")
    PORT: int = 4030
    API_V1_PREFIX: str = "/api/v1"
    DEBUG: bool = False

    # Zolexora auth service: verifies every bearer token (/api/v1/auth/me). Platform admins
    # are the auth service's is_platform_admin users; there is no local allowlist.
    AUTH_SERVICE_URL: Optional[str] = Field(default=None, validation_alias=AliasChoices("FLEETCORES_AUTH_SERVICE_URL", "AUTH_SERVICE_URL"))
    FLEETCORES_PRODUCT_KEY: Optional[str] = None
    # Set to 1 by compose so a localhost AUTH_SERVICE_URL is reached via host.docker.internal
    FLEETCORES_IN_DOCKER: bool = False

    # CORS (comma-separated origins via CORS_ORIGINS env var)
    CORS_ORIGINS: EnvList = Field(default=[], validation_alias=AliasChoices("FLEETCORES_CORS_ORIGINS", "CORS_ORIGINS"))

    # Database - Infisical connection credentials
    DATABASE_ZOLEXORA_FLEETCORES_HOST: Optional[str] = Field(default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_HOST")
    DATABASE_ZOLEXORA_FLEETCORES_PORT: Optional[int] = Field(default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_PORT")
    DATABASE_ZOLEXORA_FLEETCORES_NAME: Optional[str] = Field(default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_NAME")
    DATABASE_ZOLEXORA_FLEETCORES_USER: Optional[str] = Field(default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_USER")
    DATABASE_ZOLEXORA_FLEETCORES_PASSWORD: Optional[str] = Field(default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_PASSWORD")
    DATABASE_ZOLEXORA_FLEETCORES_EXTERNAL_DATABASE_URL: Optional[str] = Field(
        default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_EXTERNAL_DATABASE_URL"
    )
    DATABASE_ZOLEXORA_FLEETCORES_INTERNAL_DATABASE_URL: Optional[str] = Field(
        default=None, validation_alias="DATABASE_ZOLEXORA_FLEETCORES_INTERNAL_DATABASE_URL"
    )

    # Optional direct DATABASE_URL overrides (and dedicated privileged credentials for Alembic migrations)
    DATABASE_URL_OVERRIDE: Optional[str] = Field(default=None, validation_alias="DATABASE_URL")
    MIGRATION_DATABASE_URL_OVERRIDE: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_MIGRATION_URL", "MIGRATION_DATABASE_URL"),
    )
    DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER: Optional[str] = Field(
        default=None,
        validation_alias="DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER",
    )
    DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD: Optional[str] = Field(
        default=None,
        validation_alias="DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD",
    )

    @staticmethod
    def _to_async_url(url: str) -> str:
        if url.startswith("postgresql://"):
            return url.replace("postgresql://", "postgresql+asyncpg://", 1)
        if url.startswith("postgres://"):
            return url.replace("postgres://", "postgresql+asyncpg://", 1)
        return url

    @computed_field
    @property
    def DATABASE_URL(self) -> str:
        if self.DATABASE_URL_OVERRIDE:
            return self.DATABASE_URL_OVERRIDE
        if self.DATABASE_ZOLEXORA_FLEETCORES_EXTERNAL_DATABASE_URL:
            return self.DATABASE_ZOLEXORA_FLEETCORES_EXTERNAL_DATABASE_URL
        if self.DATABASE_ZOLEXORA_FLEETCORES_HOST and self.DATABASE_ZOLEXORA_FLEETCORES_USER:
            user = self.DATABASE_ZOLEXORA_FLEETCORES_USER
            pwd = quote_plus(self.DATABASE_ZOLEXORA_FLEETCORES_PASSWORD or "")
            host = self.DATABASE_ZOLEXORA_FLEETCORES_HOST
            port = self.DATABASE_ZOLEXORA_FLEETCORES_PORT or 5432
            db_name = self.DATABASE_ZOLEXORA_FLEETCORES_NAME
            if not db_name:
                raise ValueError("DATABASE_ZOLEXORA_FLEETCORES_NAME must be set alongside DATABASE_ZOLEXORA_FLEETCORES_HOST")
            return f"postgresql://{user}:{pwd}@{host}:{port}/{db_name}"
        if self.DATABASE_ZOLEXORA_FLEETCORES_INTERNAL_DATABASE_URL:
            return self.DATABASE_ZOLEXORA_FLEETCORES_INTERNAL_DATABASE_URL
        raise ValueError(
            "No database URL configured. Set DATABASE_URL or DATABASE_ZOLEXORA_FLEETCORES_* environment variables."
        )

    @computed_field
    @property
    def MIGRATION_DATABASE_URL(self) -> str:
        """Database URL used by Alembic DDL migrations (falls back to runtime DATABASE_URL)."""
        if self.MIGRATION_DATABASE_URL_OVERRIDE:
            return self.MIGRATION_DATABASE_URL_OVERRIDE
        if self.DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER:
            if not self.DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD:
                raise ValueError(
                    "DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD must be set alongside DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER"
                )
            if not self.DATABASE_ZOLEXORA_FLEETCORES_HOST or not self.DATABASE_ZOLEXORA_FLEETCORES_NAME:
                raise ValueError(
                    "DATABASE_ZOLEXORA_FLEETCORES_HOST and DATABASE_ZOLEXORA_FLEETCORES_NAME must be set alongside DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER"
                )
            user = self.DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER
            pwd = quote_plus(self.DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD)
            host = self.DATABASE_ZOLEXORA_FLEETCORES_HOST
            port = self.DATABASE_ZOLEXORA_FLEETCORES_PORT or 5432
            db_name = self.DATABASE_ZOLEXORA_FLEETCORES_NAME
            return f"postgresql://{user}:{pwd}@{host}:{port}/{db_name}"
        return self.DATABASE_URL

    @computed_field
    @property
    def ASYNC_DATABASE_URL(self) -> str:
        return self._to_async_url(self.DATABASE_URL)

    @computed_field
    @property
    def ASYNC_MIGRATION_DATABASE_URL(self) -> str:
        return self._to_async_url(self.MIGRATION_DATABASE_URL)

    # Payment Gateway (Cashfree)
    CASHFREE_APP_ID: Optional[str] = Field(default=None, validation_alias="CASHFREE_APP_ID")
    CASHFREE_SECRET_KEY: Optional[str] = Field(default=None, validation_alias="CASHFREE_SECRET_KEY")
    CASHFREE_ENV: str = Field(default="TEST", validation_alias="CASHFREE_ENV")  # TEST or PROD

    # Storage (Cloudflare R2 & Cloudinary)
    CLOUDFLARE_ACCOUNT_ID: Optional[str] = Field(
        default=None, validation_alias="CLOUDFLARE_ACCOUNT_ID"
    )
    R2_ACCESS_KEY_ID: Optional[str] = Field(default=None, validation_alias=AliasChoices("CLOUDFLARE_R2_ACCESS_KEY", "STORAGE_ACCESS_KEY_ID"))
    R2_SECRET_ACCESS_KEY: Optional[str] = Field(default=None, validation_alias=AliasChoices("CLOUDFLARE_R2_SECRET_KEY", "STORAGE_SECRET_ACCESS_KEY"))
    R2_BUCKET_NAME: Optional[str] = Field(default=None, validation_alias=AliasChoices("CLOUDFLARE_R2_BUCKET", "STORAGE_BUCKET"))
    R2_ENDPOINT_URL: Optional[str] = Field(default=None, validation_alias=AliasChoices("R2_ENDPOINT_URL", "STORAGE_ENDPOINT_URL"))
    # Public base URL documents are served from (custom domain or r2.dev URL)
    R2_PUBLIC_BASE_URL: Optional[str] = Field(default=None, validation_alias=AliasChoices("R2_PUBLIC_BASE_URL", "STORAGE_PUBLIC_URL_PREFIX"))

    CLOUDINARY_CLOUD_NAME: Optional[str] = Field(default=None, validation_alias="CLOUDINARY_CLOUD_NAME")
    CLOUDINARY_URL: Optional[str] = Field(default=None, validation_alias="CLOUDINARY_URL")

    # Transactional email: Admincore is preferred when its product credentials are configured.
    ADMINCORE_EMAIL_ROUTER_URL: Optional[str] = Field(default=None, validation_alias="ADMINCORE_EMAIL_ROUTER_URL")
    ADMINCORE_EMAIL_PRODUCT_KEY: Optional[str] = Field(default=None, validation_alias="ADMINCORE_EMAIL_PRODUCT_KEY")
    RESEND_API_KEY: Optional[str] = Field(default=None, validation_alias="RESEND_API_KEY")
    RESEND_FROM_EMAIL: Optional[str] = Field(default=None, validation_alias="RESEND_FROM_EMAIL")

    @model_validator(mode="after")
    def validate_email_transport(self):
        has_router = bool(self.ADMINCORE_EMAIL_ROUTER_URL)
        has_product_key = bool(self.ADMINCORE_EMAIL_PRODUCT_KEY)
        if has_router != has_product_key:
            raise ValueError("ADMINCORE_EMAIL_ROUTER_URL and ADMINCORE_EMAIL_PRODUCT_KEY must be configured together")
        if has_router:
            try:
                parsed = urlsplit(self.ADMINCORE_EMAIL_ROUTER_URL or "")
                parsed.port
            except ValueError as exc:
                raise ValueError("ADMINCORE_EMAIL_ROUTER_URL must be a valid dispatch URL") from exc
            host = (parsed.hostname or "").lower()
            loopback = host in {"localhost", "127.0.0.1", "::1", "host.docker.internal"} or host.endswith(".localhost")
            local_http = self.ENVIRONMENT == "development" and parsed.scheme == "http" and loopback
            if (
                (not local_http and parsed.scheme != "https")
                or parsed.path != "/api/email/dispatch"
                or not host
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
            ):
                raise ValueError("ADMINCORE_EMAIL_ROUTER_URL must be the HTTPS /api/email/dispatch URL (HTTP loopback only in development)")
        elif self.RESEND_API_KEY and not self.RESEND_FROM_EMAIL:
            raise ValueError("RESEND_FROM_EMAIL is required when direct Resend email is configured")
        return self

    # Background Tasks (Redis & Dramatiq)
    REDIS_URL_OVERRIDE: Optional[str] = Field(default=None, validation_alias="REDIS_URL")
    # Individual parts as stored in Infisical (Cache_And_Async: REDIS_DATABASE_R1_*)
    REDIS_HOST: Optional[str] = Field(default=None, validation_alias=AliasChoices("REDIS_DATABASE_R1_HOST", "REDIS_HOST"))
    REDIS_PORT: int = Field(default=6379, validation_alias=AliasChoices("REDIS_DATABASE_R1_PORT", "REDIS_PORT"))
    REDIS_USERNAME: Optional[str] = Field(default=None, validation_alias=AliasChoices("REDIS_DATABASE_R1_USERNAME", "REDIS_USERNAME"))
    REDIS_PASSWORD: Optional[str] = Field(default=None, validation_alias=AliasChoices("REDIS_DATABASE_R1_PASSWORD", "REDIS_PASSWORD"))
    REDIS_DB: int = Field(default=0, validation_alias="REDIS_DB")
    REDIS_USE_SSL: bool = Field(default=False, validation_alias="REDIS_USE_SSL")

    @computed_field
    @property
    def REDIS_URL(self) -> Optional[str]:
        if self.REDIS_URL_OVERRIDE:
            return self.REDIS_URL_OVERRIDE
        if not self.REDIS_HOST:
            return None
        scheme = "rediss" if self.REDIS_USE_SSL else "redis"
        user = quote_plus(self.REDIS_USERNAME or "")
        auth = f"{user}:{quote_plus(self.REDIS_PASSWORD)}@" if self.REDIS_PASSWORD else ""
        return f"{scheme}://{auth}{self.REDIS_HOST}:{self.REDIS_PORT}/{self.REDIS_DB}"

    # IANA timezone for operational dates without an offset (e.g. R1 CSV imports), e.g. Asia/Kolkata
    OPERATIONS_TIMEZONE: Optional[str] = Field(default=None, validation_alias="OPERATIONS_TIMEZONE")

    # Observability (Sentry) — accepts both FLEETCORES_SENTRY_DSN and SENTRY_DSN
    SENTRY_DSN: Optional[str] = Field(default=None, validation_alias=AliasChoices("FLEETCORES_SENTRY_DSN", "SENTRY_DSN"))

    # Passenger notifications
    PASSENGER_NOTIFY_WEBHOOK_URL: Optional[str] = Field(default=None, validation_alias="PASSENGER_NOTIFY_WEBHOOK_URL")
    FLEETCORES_PUBLIC_WEB_URL: Optional[str] = None

    @property
    def IS_DEV_OR_TEST(self) -> bool:
        return self.ENVIRONMENT in ("development", "test")


settings = Settings()
