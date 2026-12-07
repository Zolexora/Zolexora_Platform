import json
from typing import Annotated, List, Optional, Literal, Dict, Any

from pydantic import BaseModel, Field, field_validator, model_validator


EmailAddress = Annotated[str, Field(min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
ProductSlug = Annotated[str, Field(min_length=1, max_length=80, pattern=r"^[a-z0-9][a-z0-9._-]*$")]
PercentThreshold = Annotated[float, Field(gt=0, le=100)]


class EmailAlertRules(BaseModel):
    bounce_rate_thresholds: Dict[ProductSlug, PercentThreshold] = Field(default_factory=dict, max_length=100)
    provider_usage_threshold_percent: PercentThreshold = 90

class EmailSendRequest(BaseModel):
    product: str = Field(min_length=1, max_length=80, pattern=r"^[a-z0-9][a-z0-9._-]*$")
    to: List[EmailAddress] = Field(min_length=1, max_length=50)
    subject: str = Field(min_length=1, max_length=998, pattern=r"^[^\r\n]+$")
    html_content: Optional[str] = Field(default=None, max_length=100_000)
    text_content: Optional[str] = Field(default=None, max_length=100_000)
    sender_name: Optional[str] = Field(default="Zolexora Platform", max_length=200)
    sender_email: Optional[EmailAddress] = None
    metadata: Optional[Dict[str, Any]] = Field(default=None, max_length=32)

    @field_validator("product", "subject", "sender_name", "sender_email", mode="before")
    @classmethod
    def trim_header_fields(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value

    @field_validator("metadata")
    @classmethod
    def metadata_size_limit(cls, value: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if value is not None and len(json.dumps(value, ensure_ascii=False).encode("utf-8")) > 10_000:
            raise ValueError("metadata must be 10 KB or smaller")
        return value

    @model_validator(mode="after")
    def require_message_body(self):
        if not (self.html_content and self.html_content.strip()) and not (self.text_content and self.text_content.strip()):
            raise ValueError("html_content or text_content is required")
        return self

class EmailSendResponse(BaseModel):
    success: bool
    message_id: str
    provider_used: Optional[Literal["resend", "brevo", "sendgrid"]] = None
    account_used: str
    status: Literal["queued", "sent", "failed", "unknown"]
    attempt_count: int
    timestamp: str
    detail: Optional[str] = None

class ProviderQuotaMetric(BaseModel):
    provider: Literal["resend", "brevo", "sendgrid"]
    account_id: str  # connection id
    name: str = ""
    daily_limit: int
    daily_used: int
    remaining_today: int
    usage_percentage: float
    is_throttled: bool


class ProductQuotaMetric(BaseModel):
    product: ProductSlug
    daily_limit: int = Field(ge=1)
    daily_used: int = Field(ge=0)
    remaining_today: int = Field(ge=0)
    usage_percentage: float = Field(ge=0)
    is_throttled: bool


class EmailQuotasResponse(BaseModel):
    providers: List[ProviderQuotaMetric]
    products: List[ProductQuotaMetric] = Field(default_factory=list)
    timestamp: str

class EmailLogRecord(BaseModel):
    id: str
    message_id: str
    provider: str
    account: str
    product: str
    recipient: str
    recipient_count: int = Field(default=1, ge=1, le=50)
    subject: str
    status: Literal[
        "queued", "sent", "delayed", "delivered", "bounced", "partially_delivered",
        "complained", "suppressed", "failed", "unknown",
    ]
    sent_at: str
    bounce_reason: Optional[str] = None
    outcome_note: Optional[str] = None
    opened: bool = False
    clicked: bool = False
    delivered_count: int = Field(default=0, ge=0, le=50)
    bounced_count: int = Field(default=0, ge=0, le=50)
    complained_count: int = Field(default=0, ge=0, le=50)
    suppressed_count: int = Field(default=0, ge=0, le=50)

class EmailLogsResponse(BaseModel):
    logs: List[EmailLogRecord]
    total: int
    page: int
    limit: int
    source: Literal["mongodb_mirror", "local_retained"] = "local_retained"
    mirror_pending_count: int = 0

class EmailProductHealth(BaseModel):
    product: str
    messages_sent: int
    messages_failed: int
    messages_unknown: int
    delivered_recipients: int
    bounced_recipients: int
    complained_recipients: int
    suppressed_recipients: int
    delivery_rate_percent: Optional[float]
    bounce_rate_percent: Optional[float]
    delivered_messages: int
    opened_messages: int
    clicked_messages: int
    open_rate_percent: Optional[float]
    click_rate_percent: Optional[float]

class EmailDeliveryHealthResponse(BaseModel):
    products: List[EmailProductHealth]
    retained_log_count: int
    source: Literal["mongodb_mirror", "local_retained"]
    mirror_pending_count: int = 0
    timestamp: str
