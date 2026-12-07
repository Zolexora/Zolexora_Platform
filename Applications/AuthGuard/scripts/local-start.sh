#!/usr/bin/env bash

set -euo pipefail

# Always execute from the repository root.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$REPO_ROOT"

echo "======================================"
echo " Zolexora AuthGuard - Local Development"
echo "======================================"

# Re-run this script once under Infisical so every selected service inherits the
# project secrets. The guard prevents an infinite re-exec loop.
if [ -z "${AUTHGUARD_SECRETS_LOADED:-}" ]; then
  export AUTHGUARD_SECRETS_LOADED=1
  exec bash CmdHelper/setup/with-infisical.sh Applications/AuthGuard \
    bash Applications/AuthGuard/scripts/local-start.sh "$@"
fi

echo "Which services would you like to start locally?"
echo "1) All Services (Default)"
echo "2) Auth Service"
echo "3) MyAccount Frontend"
echo "4) Custom (type: auth myaccount)"
echo "0) Cancel"
echo "======================================"
read -r -p "Select an option [1]: " OPTION
OPTION="${OPTION:-1}"

SERVICES=""
case "$OPTION" in
  1) SERVICES="auth myaccount" ;;
  2) SERVICES="auth" ;;
  3) SERVICES="myaccount" ;;
  4) read -r -p "Enter service names (auth myaccount): " SERVICES ;;
  0) echo "Cancelled."; exit 0 ;;
  *) echo "Invalid option. Exiting." >&2; exit 1 ;;
esac

case " $SERVICES " in
  *" auth "*) : "${PORT:?PORT is not set in Infisical (AuthGuard)}" ;;
esac
case " $SERVICES " in
  *" myaccount "*)
    : "${AUTH_SERVICE_PUBLIC_URL:?AUTH_SERVICE_PUBLIC_URL is not set in Infisical (AuthGuard)}"
    : "${MYACCOUNT_PUBLIC_URL:?MYACCOUNT_PUBLIC_URL is not set in Infisical (AuthGuard)}"
    : "${MYACCOUNT_TURNSTILE_SITE_KEY:?MYACCOUNT_TURNSTILE_SITE_KEY is not set in Infisical (AuthGuard)}"
    ;;
esac

PIDS=()

cleanup() {
  echo -e "\nStopping local services..."
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  echo "All local services stopped."
  exit 0
}

trap cleanup INT TERM

ensure_shared_packages() {
  if [ ! -f WorkSpace/utils/dist/zolexora-id.js ]; then
    echo "Building shared utility package..."
    pnpm --filter @zolexora/utils build
  fi
  echo "Building shared auth client..."
  pnpm --filter @zolexora/auth-client build
}

case " $SERVICES " in
  *" auth "*)
    echo "Starting Auth Service (port $PORT)..."
    pnpm --filter @zolexora/auth-service dev &
    PIDS+=("$!")
    ;;
esac

case " $SERVICES " in
  *" myaccount "*)
    ensure_shared_packages
    echo "Starting MyAccount Frontend (port 3082)..."
    pnpm --filter @zolexora/myaccount dev &
    PIDS+=("$!")
    ;;
esac

if [ "${#PIDS[@]}" -eq 0 ]; then
  echo "No valid services selected. Use: auth myaccount" >&2
  exit 1
fi

echo "======================================"
echo "Services are starting! (Press Ctrl+C to stop all)"
case " $SERVICES " in
  *" auth "*) echo "- Auth Service: http://localhost:$PORT" ;;
esac
case " $SERVICES " in
  *" myaccount "*) echo "- MyAccount authentication: http://localhost:3082/authentication" ;;
esac
echo "======================================"

wait
