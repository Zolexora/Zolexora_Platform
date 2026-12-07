#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$REPO_ROOT"

echo "======================================"
echo " Admincore - Local Development"
echo "======================================"

# Load Admincore configuration and secrets once for all selected services.
if [[ -z "${ADMINCORE_SECRETS_LOADED:-}" ]]; then
  export ADMINCORE_SECRETS_LOADED=1
  exec bash CmdHelper/setup/with-infisical.sh Applications/Admincore \
    bash Applications/Admincore/scripts/local-start.sh "$@"
fi

export ADMIN_DATA_DIR="${ADMIN_DATA_DIR:-$REPO_ROOT/Applications/Admincore/.data}"
mkdir -p -m 700 "$ADMIN_DATA_DIR"
chmod 700 "$ADMIN_DATA_DIR"

if [[ $# -gt 0 ]]; then
  case "$1" in
    backend|frontend) SERVICES="$1" ;;
    all|both) SERVICES="backend frontend" ;;
    *) echo "Usage: $0 [backend|frontend|all]" >&2; exit 2 ;;
  esac
else
  echo "Which services would you like to start locally?"
  echo "1) All Services (Default)"
  echo "2) Backend API"
  echo "3) Frontend"
  echo "4) Custom (type: backend frontend)"
  echo "0) Cancel"
  echo "======================================"
  read -r -p "Select an option [1]: " OPTION || OPTION=""
  OPTION="${OPTION:-1}"

  case "$OPTION" in
    1) SERVICES="backend frontend" ;;
    2) SERVICES="backend" ;;
    3) SERVICES="frontend" ;;
    4)
      read -r -p "Enter service names (backend frontend): " SERVICES || SERVICES=""
      ;;
    0) echo "Cancelled."; exit 0 ;;
    *) echo "Invalid option. Exiting." >&2; exit 1 ;;
  esac
fi

case " $SERVICES " in
  *" backend "*)
    : "${AUTH_SERVICE_URL:?AUTH_SERVICE_URL is not set in Infisical (Applications/Admincore)}"
    : "${INFISICAL_CLIENT_ID:?INFISICAL_CLIENT_ID is not set in Infisical (Applications/Admincore)}"
    : "${INFISICAL_CLIENT_SECRET:?INFISICAL_CLIENT_SECRET is not set in Infisical (Applications/Admincore)}"
    ;;
esac
case " $SERVICES " in
  *" frontend "*)
    : "${AUTH_SERVICE_PUBLIC_URL:?AUTH_SERVICE_PUBLIC_URL is not set in Infisical (Applications/Admincore)}"
    : "${TURNSTILE_SITE_KEY:?TURNSTILE_SITE_KEY is not set in Infisical (Applications/Admincore)}"
    ;;
esac

ensure_shared_packages() {
  if [[ -f WorkSpace/utils/dist/zolexora-id.js && \
        -f WorkSpace/auth-client/dist/react.js && \
        -f WorkSpace/auth-client/dist/react.d.ts && \
        -f WorkSpace/auth-client/dist/turnstile.js && \
        -f WorkSpace/auth-client/dist/turnstile.d.ts ]]; then
    return
  fi

  echo "Building shared auth packages..."
  pnpm --filter @zolexora/utils build
  pnpm --filter @zolexora/auth-client build
}

PIDS=()
# Each service gets a process group so cleanup also stops reloaders and child workers.
if ! command -v setsid >/dev/null 2>&1; then
  echo "The local start script requires setsid to manage service process groups." >&2
  exit 1
fi

cleanup() {
  local exit_status=$?
  trap - EXIT INT TERM
  echo -e "\nStopping local services..."
  for pid in "${PIDS[@]}"; do
    kill -INT -- "-$pid" 2>/dev/null || true
  done
  for pid in "${PIDS[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
  echo "All local services stopped."
  exit "$exit_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

case " $SERVICES " in
  *" backend "*)
    bash Applications/Admincore/scripts/api-setup.sh
    echo "Starting Admincore API (port 4041)..."
    setsid env PYTHONPATH=Applications/Admincore/backend \
      Applications/Admincore/backend/.venv/bin/python -m uvicorn app.main:app \
      --reload --reload-dir Applications/Admincore/backend/app --host 127.0.0.1 --port 4041 \
      --app-dir Applications/Admincore/backend &
    PIDS+=("$!")
    ;;
esac

case " $SERVICES " in
  *" frontend "*)
    ensure_shared_packages
    echo "Starting Admincore frontend (port 3095)..."
    setsid bash -c 'cd Applications/Admincore/frontend && exec node node_modules/next/dist/bin/next dev -p 3095' &
    PIDS+=("$!")
    ;;
esac

if [[ "${#PIDS[@]}" -eq 0 ]]; then
  echo "No valid services selected. Use: backend frontend" >&2
  exit 1
fi

echo "======================================"
echo "Services are starting! (Press Ctrl+C to stop all)"
case " $SERVICES " in
  *" frontend "*) echo "- Admincore: http://localhost:3095" ;;
esac
case " $SERVICES " in
  *" backend "*) echo "- Admincore API: http://localhost:4041/api" ;;
esac
echo "- AuthGuard must be running separately."
echo "======================================"

if [[ "${#PIDS[@]}" -eq 1 ]]; then
  wait "${PIDS[0]}"
else
  # If either service exits, return through the cleanup trap instead of leaving
  # the other service orphaned while the launcher appears to remain healthy.
  wait -n "${PIDS[@]}"
fi
