from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal['development', 'test', 'staging', 'production']


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        case_sensitive=False,
        extra='ignore',
    )

    app_name: str = Field(default='the-textile-care-api')
    app_env: Environment = Field(default='production')
    app_port: int = Field(default=4010)
    app_base_url: str = Field(default='http://localhost:4010')
    api_base_url: str = Field(default='http://localhost:4010')
    database_url: str = Field(...)
    redis_url: str = Field(default='redis://localhost:6379/0')
    auth_secret: str = Field(...)
    cors_allowed_origins: str = Field(default='http://localhost:3000,http://localhost:3001')
    sentry_dsn: str | None = None
    otel_exporter_otlp_endpoint: str | None = None


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
