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

: "${INFISICAL_ENV:?INFISICAL_ENV was not selected by the Infisical launcher}"
export ENVIRONMENT="$INFISICAL_ENV"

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

REQUIRED_KEYS=(INFISICAL_ENV)
case " $SERVICES " in
  *" backend "*) REQUIRED_KEYS+=(AUTH_SERVICE_URL INFISICAL_CLIENT_ID INFISICAL_CLIENT_SECRET INFISICAL_SITE_URL) ;;
esac
case " $SERVICES " in
  *" frontend "*) REQUIRED_KEYS+=(AUTH_SERVICE_PUBLIC_URL MYACCOUNT_PUBLIC_URL ADMINCORE_API_PROXY_TARGET) ;;
esac

MISSING_KEYS=()
for key in "${REQUIRED_KEYS[@]}"; do
  [[ -n "${!key:-}" ]] || MISSING_KEYS+=("$key")
done
if ((${#MISSING_KEYS[@]})); then
  echo "❌ Missing required Admincore keys in Infisical (Applications/Admincore):" >&2
  printf '  - %s\n' "${MISSING_KEYS[@]}" >&2
  exit 1
fi

export ADMIN_DATA_DIR="${ADMIN_DATA_DIR:-$REPO_ROOT/Applications/Admincore/.data}"
mkdir -p -m 700 "$ADMIN_DATA_DIR"
chmod 700 "$ADMIN_DATA_DIR"

ensure_shared_packages() {
  if [[ ! -f WorkSpace/utils/dist/zolexora-id.js ]]; then
    echo "Building shared utility package..."
    pnpm --filter @zolexora/utils build
  fi
  echo "Building shared auth client..."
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
  trap - EXIT INT TERM HUP
  echo -e "\nStopping local services..."
  for pid in "${PIDS[@]}"; do
    kill -TERM -- "-$pid" 2>/dev/null || true
  done
  for _ in 1 2 3 4 5 6; do
    local alive=0
    for pid in "${PIDS[@]}"; do
      if kill -0 -- "-$pid" 2>/dev/null; then
        alive=1
        break
      fi
    done
    ((alive == 0)) && break
    sleep 0.5
  done
  for pid in "${PIDS[@]}"; do
    if kill -0 -- "-$pid" 2>/dev/null; then
      kill -KILL -- "-$pid" 2>/dev/null || true
    fi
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
