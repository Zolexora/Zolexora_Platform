from typing import List
from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    PROJECT_NAME: str = "Zolexora IronClub API"
    VERSION: str = "1.0.0"
    API_V1_STR: str = "/api/v1"
    
    # Security (must be provided via Infisical / environment — never hardcoded)
    SECRET_KEY: str = Field(validation_alias=AliasChoices("SECRET_KEY", "IRONCLUB_SECRET_KEY"))
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 days
    GATE_HARDWARE_API_KEY: str = Field(...)
    
    # Database
    DATABASE_URL: str = Field(...)
    
    # Redis
    REDIS_URL: str = Field(default="redis://localhost:6382/0")
    
    # CORS
    CORS_ORIGINS: List[str] = [
        "http://localhost:3040", # Admin web
        "http://localhost:3041", # Member web
        "http://localhost:8085", # Nginx reverse proxy
        "http://127.0.0.1:3040",
        "http://127.0.0.1:3041",
        "http://127.0.0.1:8085",
    ]
    
    class Config:
        case_sensitive = True

settings = Settings()
