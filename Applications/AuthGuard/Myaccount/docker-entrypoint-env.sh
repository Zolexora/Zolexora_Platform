#!/bin/sh
# Writes window.__ENV__ (served as /env-config.js) from the container environment (Infisical).
set -eu
out=/usr/share/nginx/html/env-config.js
{
  echo "window.__ENV__ = {"
  for var in AUTH_SERVICE_PUBLIC_URL MYACCOUNT_PUBLIC_URL \
    MYACCOUNT_TURNSTILE_SITE_KEY TURNSTILE_SITE_KEY \
    MYACCOUNT_NEXT_PUBLIC_FIREBASE_API_KEY MYACCOUNT_NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN \
    MYACCOUNT_NEXT_PUBLIC_FIREBASE_APP_ID MYACCOUNT_NEXT_PUBLIC_FIREBASE_PROJECT_ID \
    NEXT_PUBLIC_FIREBASE_API_KEY NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN \
    NEXT_PUBLIC_FIREBASE_APP_ID NEXT_PUBLIC_FIREBASE_PROJECT_ID \
    NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_API_KEY NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_AUTH_DOMAIN \
    NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_APP_ID $(env | grep -oE '^VITE_[A-Z0-9_]+' || true); do
    eval "val=\${$var-}"
    esc=$(printf '%s' "$val" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/</\\u003c/g')
    printf '  "%s": "%s",\n' "$var" "$esc"
  done
  echo "};"
} > "$out"
