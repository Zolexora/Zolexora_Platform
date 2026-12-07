"""Persistent email alert thresholds stored with Admincore operational data."""
import asyncio
import json
from pathlib import Path

from ..connections import admin_data_dir, write_private_json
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
    write_private_json(_rules_path(), rules.model_dump(mode="json"))
    return rules


async def get_email_alert_rules() -> EmailAlertRules:
    async with _rules_lock:
        return await asyncio.to_thread(_read_rules)


async def save_email_alert_rules(rules: EmailAlertRules) -> EmailAlertRules:
    async with _rules_lock:
        return await asyncio.to_thread(_write_rules, rules)
