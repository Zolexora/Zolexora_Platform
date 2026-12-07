"""Persistent email alert thresholds stored with Admincore operational data."""
import asyncio
import json
import os
import uuid
from pathlib import Path

from ..connections import admin_data_dir
from ..schemas.email import EmailAlertRules

_rules_lock = asyncio.Lock()


def _rules_path() -> Path:
    return admin_data_dir() / "email_alert_rules.json"


def _read_rules() -> EmailAlertRules:
    try:
        raw = json.loads(_rules_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return EmailAlertRules()
    return EmailAlertRules.model_validate(raw)


def _write_rules(rules: EmailAlertRules) -> EmailAlertRules:
    path = _rules_path()
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(rules.model_dump(mode="json"), stream, indent=2, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, 0o600)
    finally:
        temporary.unlink(missing_ok=True)
    return rules


async def get_email_alert_rules() -> EmailAlertRules:
    async with _rules_lock:
        return await asyncio.to_thread(_read_rules)


async def save_email_alert_rules(rules: EmailAlertRules) -> EmailAlertRules:
    async with _rules_lock:
        return await asyncio.to_thread(_write_rules, rules)
