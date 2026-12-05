#!/bin/bash

# Always execute from the repository root
REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
cd "$REPO_ROOT"

echo "======================================"
echo " FLEETCORES - Local Development"
echo "======================================"

# Re-run this script once under Infisical so every service inherits the secrets
if [ -z "$FLEETCORES_SECRETS_LOADED" ]; then
    export FLEETCORES_SECRETS_LOADED=1
    exec bash CmdHelper/setup/with-infisical.sh Applications/FleetCores bash Applications/FleetCores/CmdHelper/local-start.sh "$@"
fi

# Everything comes from Infisical. NODE_ENV is deliberately NOT defaulted: development
# mode unlocks destructive dev tooling, so it must be set explicitly in Infisical, and only
# for an environment whose database is not production.
: "${FLEETCORES_BACKEND_PORT:?FLEETCORES_BACKEND_PORT is not set in Infisical (/FleetCores)}"
# Vite dev servers proxy /api to the backend started by this script
export FLEETCORES_DEV_API_PROXY_TARGET="http://127.0.0.1:$FLEETCORES_BACKEND_PORT"

echo "Which services would you like to start locally?"
echo "1) All Services (Default)"
echo "2) Fleet Service"
echo "3) Fleet WebApp"
echo "4) Fleet Admin"
echo "5) Custom (type specific names)"
echo "0) Cancel"
echo "======================================"
read -p "Select an option [1]: " OPTION

# Default to option 1 if empty
OPTION=${OPTION:-1}

SERVICES=""
case $OPTION in
    1) SERVICES="backend webapp admin" ;;
    2) SERVICES="backend" ;;
    3) SERVICES="webapp" ;;
    4) SERVICES="admin" ;;
    5) 
        read -p "Enter service names (e.g. backend webapp admin): " SERVICES
        ;;
    0) 
        echo "Cancelled."
        exit 0 
        ;;
    *) 
        echo "Invalid option. Exiting."
        exit 1 
        ;;
esac

    ensure_backend_environment() {
        if ! command -v python3.12 >/dev/null 2>&1; then
            echo "Installing Python 3.12 and virtualenv support..."
            sudo apt-get update
            sudo apt-get install -y python3.12 python3.12-venv
        fi

        if [ ! -x Applications/FleetCores/fleet-services/backend/.venv/bin/python ]; then
            echo "Creating backend Python 3.12 virtual environment..."
            python3.12 -m venv Applications/FleetCores/fleet-services/backend/.venv
        fi

        if ! Applications/FleetCores/fleet-services/backend/.venv/bin/python -c "import uvicorn" >/dev/null 2>&1; then
            echo "Installing backend Python dependencies..."
            Applications/FleetCores/fleet-services/backend/.venv/bin/python -m pip install --upgrade pip
            Applications/FleetCores/fleet-services/backend/.venv/bin/python -m pip install -e Applications/FleetCores/fleet-services/backend
            Applications/FleetCores/fleet-services/backend/.venv/bin/python -m pip install greenlet
        fi

        # Keep the local backend environment test-ready. pytest is a development
        # dependency and is intentionally not installed by the runtime package.
        if ! Applications/FleetCores/fleet-services/backend/.venv/bin/python -c "import pytest, pytest_asyncio" >/dev/null 2>&1; then
            echo "Installing backend test dependencies..."
            Applications/FleetCores/fleet-services/backend/.venv/bin/python -m pip install \
                'pytest>=8.3.0' 'pytest-asyncio>=0.24.0'
        fi
    }

echo "Starting local services: $SERVICES"

# We will store PIDs so we can kill them all cleanly on Ctrl+C
PIDS=""

cleanup() {
    echo -e "\nStopping local services..."
    for PID in $PIDS; do
        kill $PID 2>/dev/null || true
    done
    echo "All local services stopped."
    exit 0
}

# Trap Ctrl+C (SIGINT) to run the cleanup function
trap cleanup SIGINT SIGTERM

if [[ "$SERVICES" == *"backend"* ]]; then
    ensure_backend_environment
    echo "Starting Backend API (port $FLEETCORES_BACKEND_PORT)..."
    PYTHONPATH=Applications/FleetCores/fleet-services/backend Applications/FleetCores/fleet-services/backend/.venv/bin/python -m uvicorn app.main:app --reload --host 127.0.0.1 --port "$FLEETCORES_BACKEND_PORT" --app-dir Applications/FleetCores/fleet-services/backend &
    PIDS="$PIDS $!"
fi

if [[ "$SERVICES" == *"webapp"* ]]; then
    echo "Starting Fleet Webapp..."
    pnpm --filter @zolexora/fleet-webapp run dev &
    PIDS="$PIDS $!"
fi

if [[ "$SERVICES" == *"admin"* ]]; then
    echo "Starting Admin Dashboard..."
    pnpm --filter @zolexora/fleet-admin run dev &
    PIDS="$PIDS $!"
fi

echo "======================================"
echo "Services are starting! (Press Ctrl+C to stop all)"

if [[ "$SERVICES" == *"webapp"* ]]; then
    echo "- Fleet Webapp: http://localhost:3031"
fi
if [[ "$SERVICES" == *"admin"* ]]; then
    echo "- Admin Dashboard: http://localhost:3032"
fi
if [[ "$SERVICES" == *"backend"* ]]; then
    echo "- Backend API: http://localhost:$FLEETCORES_BACKEND_PORT (/docs only when NODE_ENV=development)"
fi
echo "======================================"

# Wait for all background processes to keep the script running
wait
