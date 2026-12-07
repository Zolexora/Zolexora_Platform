#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$REPO_ROOT"

requirements=Applications/Admincore/backend/requirements-dev.txt
base_requirements=Applications/Admincore/backend/requirements.txt
installer_requirements=Applications/Admincore/backend/installer.txt
venv=Applications/Admincore/backend/.venv
python="$venv/bin/python"
stamp="$venv/.requirements-dev.sha256"

if ! command -v python3.12 >/dev/null 2>&1; then
  echo "Python 3.12 is required to prepare the Admincore backend." >&2
  exit 1
fi

if [[ ! -x "$python" ]]; then
  echo "Creating Admincore backend virtual environment..."
  python3.12 -m venv "$venv"
fi
if ! "$python" -c "import sys; assert sys.version_info[:2] == (3, 12)" >/dev/null 2>&1; then
  echo "Admincore's existing .venv is not Python 3.12. Remove Applications/Admincore/backend/.venv and rerun this command." >&2
  exit 1
fi

"$python" -m pip install --quiet --disable-pip-version-check --no-cache-dir \
  --require-hashes --no-deps -r "$installer_requirements"

requirements_hash="$(sha256sum "$requirements" "$base_requirements" "$installer_requirements" | sha256sum | cut -d' ' -f1)"
installed_hash="$(cat "$stamp" 2>/dev/null || true)"
if [[ "$requirements_hash" != "$installed_hash" ]] || ! "$python" -c \
  "import asyncpg, boto3, fastapi, httpx, motor, pydantic, supabase, svix, uvicorn" >/dev/null 2>&1; then
  echo "Installing Admincore backend dependencies..."
  "$python" -m pip install --disable-pip-version-check --no-cache-dir -r "$requirements"
  printf '%s\n' "$requirements_hash" > "$stamp"
fi
