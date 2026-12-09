"""Deterministic caller metadata for in-process API tests; these are not credentials."""
from base64 import urlsafe_b64decode, urlsafe_b64encode
import json
import uuid
from typing import Any


def token(user_id: uuid.UUID, email: str | None = None, **claims: Any) -> str:
    payload = {"uid": str(user_id), **claims}
    if email is not None:
        payload["email"] = email
    encoded = urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")
    return f"mock.{encoded}"


def claims_from_token(value: str) -> dict[str, Any] | None:
    if not value.startswith("mock."):
        return None
    try:
        encoded = value.removeprefix("mock.")
        padded = encoded + "=" * (-len(encoded) % 4)
        payload = json.loads(urlsafe_b64decode(padded))
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) and payload.get("uid") else None
