#!/bin/bash
set -e

echo "Starting all apps in the background..."

start_app() {
  local dir=$1
  if [ -d "$dir" ]; then
    echo "Starting in $dir"
    cd "$dir"
    # check package manager
    if [ -f "pnpm-lock.yaml" ] || grep -q "pnpm" package.json; then
      pnpm install --no-frozen-lockfile >/dev/null 2>&1 || true
      if grep -q '"dev":' package.json; then
        nohup pnpm run dev > .dev.log 2>&1 &
      fi
    elif [ -f "yarn.lock" ]; then
      yarn install >/dev/null 2>&1 || true
      if grep -q '"dev":' package.json; then
        nohup yarn run dev > .dev.log 2>&1 &
      fi
    else
      npm install >/dev/null 2>&1 || true
      if grep -q '"dev":' package.json; then
        nohup npm run dev > .dev.log 2>&1 &
      fi
    fi
    cd - >/dev/null
  fi
}

start_app "Applications/FleetCores"
start_app "Applications/Engagehub"
start_app "Applications/POSLedger"
start_app "Applications/CleanWave"
start_app "Applications/RentoEasy"
start_app "Applications/MoneyCore"
start_app "Applications/Shreemati/apps/web"
start_app "Applications/ShopCraft"
start_app "Applications/Maunguard"
start_app "Applications/CoreOrbit"
start_app "Applications/Admincore/frontend"

echo "All startup commands dispatched!"
