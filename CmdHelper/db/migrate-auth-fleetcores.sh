#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

command -v psql >/dev/null 2>&1 || {
  echo "psql is required to migrate the AuthGuard database." >&2
  exit 1
}

bash CmdHelper/setup/with-infisical.sh Applications/AuthGuard bash -c '
  : "${ZOLEXORA_AUTHENTICATION_DATABASE_URL:?ZOLEXORA_AUTHENTICATION_DATABASE_URL is missing in AuthGuard Infisical}"
  python3 - <<'"'"'PY'"'"'
import os
from urllib.parse import parse_qs, unquote, urlsplit

dsn = urlsplit(os.environ["ZOLEXORA_AUTHENTICATION_DATABASE_URL"])
if dsn.scheme not in ("postgres", "postgresql") or not dsn.hostname or not dsn.path.strip("/"):
    raise SystemExit("AuthGuard database URL is not a PostgreSQL connection URL.")

os.environ["PGHOST"] = dsn.hostname
os.environ["PGPORT"] = str(dsn.port or 5432)
os.environ["PGUSER"] = unquote(dsn.username or "")
os.environ["PGPASSWORD"] = unquote(dsn.password or "")
os.environ["PGDATABASE"] = unquote(dsn.path.lstrip("/"))
query = parse_qs(dsn.query)
for parameter, environment in {
    "sslmode": "PGSSLMODE",
    "application_name": "PGAPPNAME",
    "connect_timeout": "PGCONNECT_TIMEOUT",
    "channel_binding": "PGCHANNELBINDING",
}.items():
    if parameter in query:
        os.environ[environment] = query[parameter][0]

os.execvp("psql", ["psql", "-v", "ON_ERROR_STOP=1", "-f", "CmdHelper/db/auth-service-migrate-fleetcores.sql"])
PY
'
