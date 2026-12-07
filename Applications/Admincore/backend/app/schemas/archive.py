from pydantic import BaseModel, Field


class ArchiveTargetInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    key_ref: str = Field(min_length=1, max_length=255)


class ArchiveTarget(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=80)
    key_ref: str = Field(min_length=1, max_length=255)


class ArchiveTargetProbe(BaseModel):
    status: str
    detail: str
    latency_ms: int | None = None
