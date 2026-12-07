"""Accounts view: one row per connection, with email quota state."""
import asyncio
from datetime import datetime, timezone
from typing import Optional

from .. import clients
from ..connections import PROVIDERS, Connection, list_connections, reload, store
from ..schemas.accounts import (
    AccountDiagnosticAlert,
    AccountsListResponse,
    AccountSyncResponse,
    DiscoveredAccount,
)
from .email import THROTTLE_PCT, daily_limit, get_daily_usage
from .telemetry import identifier


async def to_account(conn: Connection, probe: Optional[clients.Probe] = None) -> DiscoveredAccount:
    is_email = PROVIDERS[conn.provider].category == "email"
    daily_total = daily_limit(conn) if is_email else None
    daily_used = await asyncio.to_thread(get_daily_usage, conn.id) if is_email else None
    pct = round((daily_used or 0) / daily_total * 100, 2) if is_email else 0.0
    if conn.error:
        status = "DISCONNECTED"  # a referenced key is missing in Infisical
    elif conn.status == "DRAINING":
        status = "DRAINING"
    elif probe is not None and probe.status != "healthy":
        status = "DEGRADED"
    elif pct >= THROTTLE_PCT:
        status = "QUOTA_THROTTLED"
    else:
        status = "ACTIVE"
    return DiscoveredAccount(
        id=conn.id, provider=conn.provider, alias=conn.name, project_id_or_account_id=identifier(conn),
        status=status, quota_percentage=pct,
        daily_quota_total=daily_total,
        daily_quota_used=daily_used,
        latency_ms=probe.latency_ms if probe else None,
        health_detail=(
            probe.detail if probe and probe.status != "healthy"
            and (not conn.error or not conn.error.startswith("Not found in Infisical: "))
            else None
        ),
        last_synced_at=datetime.now(timezone.utc).isoformat(),
    )


async def get_accounts_list() -> AccountsListResponse:
    connections = await list_connections()
    probes = await clients.probe_all(connections)
    accounts = await asyncio.gather(*(to_account(c, probe) for c, probe in zip(connections, probes)))
    return AccountsListResponse(
        accounts=accounts, total_count=len(accounts),
        active_count=sum(a.status == "ACTIVE" for a in accounts),
        throttled_count=sum(a.status == "QUOTA_THROTTLED" for a in accounts),
        degraded_count=sum(a.status == "DEGRADED" for a in accounts),
        alerts=_credential_alerts(connections),
    )


def _credential_alerts(connections: list[Connection]) -> list[AccountDiagnosticAlert]:
    alerts = []
    root = store().parent.rstrip("/")
    for conn in connections:
        if not conn.error or not conn.error.startswith("Not found in Infisical: "):
            continue
        missing_refs = set(conn.error.removeprefix("Not found in Infisical: ").split(", "))
        for ref in conn.keys.values():
            if ref not in missing_refs:
                continue
            path = f"{root}/{ref}" if root else f"/{ref}"
            alerts.append(AccountDiagnosticAlert(
                severity="CRITICAL",
                provider=conn.provider,
                connection_id=conn.id,
                connection_alias=conn.name,
                expected_secret=ref.rsplit("/", 1)[-1],
                infisical_path=path,
                message=(
                    f"Connection '{conn.name}' ({conn.provider}) is disconnected because "
                    f"the Infisical key '{ref}' is missing. Restore it, then reload connections."
                ),
                timestamp=datetime.now(timezone.utc).isoformat(),
            ))
    return alerts


async def sync_from_infisical() -> AccountSyncResponse:
    """Re-resolves saved key references from Infisical without restarting Admincore."""
    connections = await reload()
    probes = await clients.probe_all(connections)
    accounts = await asyncio.gather(*(to_account(c, probe) for c, probe in zip(connections, probes)))
    alerts = _credential_alerts(connections)
    degraded = [account for account in accounts if account.status == "DEGRADED"]
    disconnected = [account for account in accounts if account.status == "DISCONNECTED"]
    return AccountSyncResponse(
        status="partial" if alerts or degraded or disconnected else "success", discovered_count=len(accounts),
        active_count=sum(a.status == "ACTIVE" for a in accounts),
        throttled_count=sum(a.status == "QUOTA_THROTTLED" for a in accounts),
        degraded_count=len(degraded),
        disconnected_count=sum(a.status == "DISCONNECTED" for a in accounts),
        diagnostics=[alert.message for alert in alerts] + [
            f"Connection '{account.alias}' ({account.provider}) probe failed: {account.health_detail or 'provider unavailable'}"
            for account in degraded
        ],
        timestamp=datetime.now(timezone.utc).isoformat(),
    )
