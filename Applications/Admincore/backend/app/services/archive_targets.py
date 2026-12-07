"""Archive destination references stored separately from database source connections."""
import asyncio
import json
import logging
import os
import time
import uuid
from pathlib import Path

import asyncpg

from ..connections import _valid_key_ref, admin_data_dir, resolve_secret_ref
from ..schemas.archive import ArchiveTarget, ArchiveTargetInput, ArchiveTargetProbe

logger = logging.getLogger("admincore.archive_targets")
_lock = asyncio.Lock()


def _path() -> Path:
    return admin_data_dir() / "archive_targets.json"


def _read() -> dict[str, ArchiveTarget]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError("Archive target registry must contain a JSON object")
    targets = {}
    for target_id, raw in data.items():
        try:
            if not isinstance(raw, dict) or not _valid_key_ref(raw.get("key_ref", "")):
                raise ValueError("invalid key reference")
            targets[target_id] = ArchiveTarget.model_validate({
                "id": target_id,
                "name": raw.get("name"),
                "key_ref": raw["key_ref"],
            })
        except (TypeError, ValueError):
            logger.warning("Skipping invalid archive target id=%s", target_id)
    return targets


def _write(targets: dict[str, ArchiveTarget]) -> None:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump({key: value.model_dump(exclude={"id"}) for key, value in targets.items()}, stream, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, 0o600)
    finally:
        temporary.unlink(missing_ok=True)


async def list_targets() -> list[ArchiveTarget]:
    async with _lock:
        return sorted(_read().values(), key=lambda target: target.name.casefold())


async def probe_target(key_ref: str) -> ArchiveTargetProbe:
    dsn = await resolve_secret_ref(key_ref)
    if dsn is None:
        raise ValueError(f"Infisical key not found: {key_ref}")
    start = time.monotonic()
    connection = None
    try:
        connection = await asyncpg.connect(dsn=dsn, timeout=5.0)
        await connection.fetchval("SELECT 1", timeout=3.0)
        latency = max(1, int((time.monotonic() - start) * 1000))
        return ArchiveTargetProbe(status="healthy", detail="PostgreSQL destination is reachable.", latency_ms=latency)
    except Exception as exc:
        logger.warning("Archive destination probe failed error_type=%s", type(exc).__name__)
        return ArchiveTargetProbe(status="degraded", detail=f"Destination is unreachable ({type(exc).__name__}).")
    finally:
        if connection is not None:
            await connection.close()


async def save_target(data: ArchiveTargetInput) -> ArchiveTarget:
    name = data.name.strip()
    if not name:
        raise ValueError("Archive destination name is required")
    key_ref = data.key_ref.strip().strip("/")
    if not key_ref:
        raise ValueError("An Infisical key reference is required")
    # Fail fast if the referenced key is missing. The value is never stored in this registry.
    if await resolve_secret_ref(key_ref) is None:
        raise ValueError(f"Infisical key not found: {key_ref}")

    async with _lock:
        targets = _read()
        if any(target.name.casefold() == name.casefold() for target in targets.values()):
            raise ValueError("An archive destination with this name already exists")
        if any(target.key_ref == key_ref for target in targets.values()):
            raise ValueError("This Infisical key is already registered as an archive destination")
        target = ArchiveTarget(id=uuid.uuid4().hex[:12], name=name, key_ref=key_ref)
        targets[target.id] = target
        await asyncio.to_thread(_write, targets)
        return target


async def delete_target(target_id: str) -> bool:
    async with _lock:
        targets = _read()
        if target_id not in targets:
            return False
        del targets[target_id]
        await asyncio.to_thread(_write, targets)
        return True
