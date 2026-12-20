#!/usr/bin/env bash
set -euo pipefail

if [[ "${INFISICAL_ENV:-}" != "test" ]]; then
  echo "FleetCores tests require the Infisical test environment." >&2
  exit 1
fi
export NODE_ENV=test
export PYTHONUNBUFFERED=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND="$REPO_ROOT/Applications/FleetCores/fleet-services/backend"
PYTHON="$BACKEND/.venv/bin/python"

if [[ ! -x "$PYTHON" ]]; then
  echo "FleetCores backend environment is missing; install it with uv sync --frozen." >&2
  exit 1
fi

cd "$BACKEND"
if [[ "${SKIP_DB_PREP:-0}" != "1" ]]; then
  echo "[fleet-test] $(date -u +%H:%M:%SZ) alembic upgrade head"
  timeout 120 "$PYTHON" -m alembic upgrade head
  echo "[fleet-test] $(date -u +%H:%M:%SZ) seed_platform_templates"
  timeout 120 "$PYTHON" -m app.modules.identity.roles.seed_platform_templates
fi
if [[ $# -eq 0 ]]; then
  set -- tests
fi
echo "[fleet-test] $(date -u +%H:%M:%SZ) pytest $*"
exec "$PYTHON" -m pytest -v -o faulthandler_timeout=90 --durations=15 "$@"
