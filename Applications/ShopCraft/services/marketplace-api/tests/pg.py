"""Test database helper (DATABASE_URL comes strictly from Infisical /Zolexora_Shop)."""

import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

API = Path(__file__).parents[1]
COMPOSE = Path(__file__).with_name("postgres-test.compose.yml")
TEST_URL = os.environ.get("DATABASE_URL") or ""
if not TEST_URL:
    raise RuntimeError("DATABASE_URL is missing — run tests via Infisical (/Zolexora_Shop)")

_ready = False


def start_database() -> None:
    host = urlparse(TEST_URL).hostname
    if host in {"127.0.0.1", "localhost"} and COMPOSE.exists():
        subprocess.run(["docker", "compose", "-f", str(COMPOSE), "up", "-d", "--wait"], check=True, capture_output=True)


def ensure_database() -> str:
    """Starts local test database if configured for localhost and migrates to head once per run."""
    global _ready
    if not _ready:
        start_database()
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=API, check=True,
                       env={**os.environ, "DATABASE_URL": TEST_URL})
        _ready = True
    return TEST_URL


def reset_marker() -> None:
    """Call after a test drops the schema, so the next ensure_database() migrates again."""
    global _ready
    _ready = False
