#!/usr/bin/env bash
set -euo pipefail

if [[ "${INFISICAL_ENV:-}" != "test" ]]; then
  echo "FleetCores tests require the Infisical test environment." >&2
  exit 1
fi
export NODE_ENV=test

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BACKEND="$REPO_ROOT/Applications/FleetCores/fleet-services/backend"
PYTHON="$BACKEND/.venv/bin/python"

if [[ ! -x "$PYTHON" ]]; then
  echo "FleetCores backend environment is missing; install it with uv sync --frozen." >&2
  exit 1
fi

cd "$BACKEND"
"$PYTHON" -m alembic upgrade head
"$PYTHON" -m app.modules.identity.roles.seed_platform_templates
if [[ $# -eq 0 ]]; then
  set -- tests
fi
exec "$PYTHON" -m pytest -q "$@"
