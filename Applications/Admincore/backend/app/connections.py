"""Connections: provider accounts the admin registers in the panel by Infisical KEY NAME.

You put the values in Infisical (admin folder, or a subfolder of it) the usual way. In the panel
you only say which key holds what, e.g. url -> SUPABASE_CORE_URL. The panel never receives or
stores a secret value: it reads values from Infisical with a read-only (Viewer) machine identity
when it needs them (cached 5 minutes).

The records themselves hold key names only (no secrets), so they live in the admin's data
volume: `$ADMIN_DATA_DIR/connections.json` = {id: {"provider", "name", "status", "keys"}}.
"""
import asyncio
import json
import logging
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator, Literal, Optional
from urllib.parse import parse_qsl, urlsplit, urlunsplit

import httpx
from pydantic import BaseModel, Field, ValidationError, model_validator

# --- Provider catalogue: drives validation and the "add connection" form -------------------

class FieldSpec(BaseModel):
    name: str
    label: str
    required: bool = True
    placeholder: str = ""  # example Infisical key name

class ProviderSpec(BaseModel):
    provider: str
    label: str
    category: Literal["database", "storage", "email", "edge"]
    fields: list[FieldSpec]
    hint: str = ""

def _f(name, label, placeholder, required=True):
    return FieldSpec(name=name, label=label, required=required, placeholder=placeholder)

def _email(prefix: str, default_limit: int) -> list[FieldSpec]:
    return [
        _f("api_key", "API key", f"{prefix}_API_KEY"),
        _f("sender_email", "Sender email", f"{prefix}_SENDER_EMAIL", required=False),
        _f("daily_limit", f"Daily limit (default {default_limit})", f"{prefix}_DAILY_LIMIT", required=False),
    ]

PROVIDERS: dict[str, ProviderSpec] = {p.provider: p for p in [
    ProviderSpec(provider="supabase", label="Supabase", category="database", fields=[
        _f("url", "Project URL", "SUPABASE_CORE_URL"),
        _f("api_key", "API key", "SUPABASE_CORE_ANON_KEY"),
        _f("pg_url", "Postgres URL (for capacity)", "SUPABASE_CORE_PG_URL", required=False),
    ], hint="The anon key is enough for health checks. For capacity, use a read-only role with pg_monitor. PostgreSQL connections require verified TLS."),
    ProviderSpec(provider="mongodb", label="MongoDB", category="database", fields=[
        _f("uri", "Connection URI", "MONGO_URI"),
        _f("database", "Database name", "MONGO_DB_NAME"),
        _f("email_log_collection", "Email-log collection", "MONGO_EMAIL_LOG_COLLECTION", required=False),
    ], hint="Remote connections require verified TLS; mongodb+srv enables it by default. A clusterMonitor user is enough (plus write on the email-log collection, if set)."),
    ProviderSpec(provider="r2", label="Cloudflare R2", category="storage", fields=[
        _f("account_id", "Account ID", "R2_ACCOUNT_ID"),
        _f("bucket", "Bucket", "R2_BUCKET_IMS"),
        _f("access_key_id", "Access key ID", "R2_ACCESS_KEY_ID"),
        _f("secret_access_key", "Secret access key", "R2_SECRET_ACCESS_KEY"),
    ], hint="Use an R2 token scoped to this bucket."),
    ProviderSpec(provider="resend", label="Resend", category="email", fields=[
        *_email("RESEND", 100),
        _f("webhook_secret", "Webhook signing secret", "RESEND_WEBHOOK_SECRET", required=False),
    ]),
    ProviderSpec(provider="brevo", label="Brevo", category="email", fields=_email("BREVO", 300)),
    ProviderSpec(provider="sendgrid", label="SendGrid", category="email", fields=_email("SENDGRID", 100)),
    ProviderSpec(provider="cloudflare", label="Cloudflare", category="edge", fields=[
        _f("account_id", "Account ID", "CF_ACCOUNT_ID"),
        _f("api_token", "API token (read-only is enough)", "CF_API_TOKEN"),
    ]),
    ProviderSpec(provider="firebase", label="Firebase", category="edge", fields=[
        _f("project_id", "Project ID", "FIREBASE_PROJECT_ID"),
        _f("web_api_key", "Web API key", "FIREBASE_WEB_API_KEY"),
    ]),
]}

ProviderName = Literal["supabase", "mongodb", "r2", "resend", "brevo", "sendgrid", "cloudflare", "firebase"]
ConnectionStatus = Literal["ACTIVE", "DRAINING"]
KEY_REF = re.compile(r"^(?:[A-Za-z0-9_\-]+/)*[A-Za-z0-9_\-.]+$")  # KEY or sub/folder/KEY
logger = logging.getLogger("admincore.connections")


def _valid_key_ref(ref: str) -> bool:
    return (
        len(ref) <= 255
        and KEY_REF.fullmatch(ref) is not None
        and all(part not in {".", ".."} for part in ref.split("/"))
    )


def admin_data_dir() -> Path:
    configured = os.environ.get("ADMIN_DATA_DIR")
    path = Path(configured) if configured else Path(__file__).resolve().parents[2] / ".data"
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    # mkdir's mode only applies to a newly created directory. Tighten an existing
    # bind mount or local directory too, because it stores connection metadata and logs.
    path.chmod(0o700)
    return path


def write_private_json(path: Path, data: object) -> None:
    """Atomically replace a private JSON state file without following a temp-path symlink."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.parent.chmod(0o700)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(data, stream, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, 0o600)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)

class Connection(BaseModel):
    id: str
    provider: ProviderName
    name: str
    status: ConnectionStatus = "ACTIVE"
    keys: dict[str, str]                                     # stored: field -> Infisical key name
    config: dict[str, str] = Field(default_factory=dict, exclude=True)  # runtime: resolved values
    error: Optional[str] = Field(default=None, exclude=True)            # runtime: e.g. key not found

    @model_validator(mode="after")
    def validate_key_references(self):
        fields = PROVIDERS[self.provider].fields
        allowed = {field.name for field in fields}
        if set(self.keys) - allowed:
            raise ValueError("Connection contains an unknown provider field")
        if any(field.required and not self.keys.get(field.name) for field in fields):
            raise ValueError("Connection is missing a required provider key reference")
        if any(not _valid_key_ref(ref) for ref in self.keys.values()):
            raise ValueError("Connection contains an invalid Infisical key reference")
        return self

class ConnectionInput(BaseModel):
    provider: ProviderName
    name: str = Field(min_length=1, max_length=80)
    keys: dict[str, str]

def validate_input(data: ConnectionInput) -> dict[str, str]:
    """Keeps only known fields, trims key names, checks required ones and the name format."""
    spec = PROVIDERS[data.provider]
    keys = {f.name: (data.keys.get(f.name) or "").strip().strip("/") for f in spec.fields}
    missing = [f.label for f in spec.fields if f.required and not keys[f.name]]
    if missing:
        raise ValueError(f"Missing: {', '.join(missing)}")
    bad = [key for key in keys.values() if key and not _valid_key_ref(key)]
    if bad:
        raise ValueError(f"Not an Infisical key name: {', '.join(bad)} (use KEY or sub/folder/KEY)")
    return {k: v for k, v in keys.items() if v}

def public_view(conn: Connection) -> dict:
    """What the browser sees: key names only (never values), plus any resolve error."""
    return {**conn.model_dump(), "error": conn.error}

# --- Infisical store ------------------------------------------------------------------------

class InfisicalError(RuntimeError):
    pass


def _infisical_site_url(raw: str, environment: str) -> str:
    try:
        parsed = urlsplit(raw.strip())
        parsed.port  # validate port syntax before any credentials are sent
    except ValueError:
        raise InfisicalError("INFISICAL_SITE_URL is invalid") from None
    hostname = (parsed.hostname or "").lower()
    loopback = hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        not hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
        or not (parsed.scheme == "https" or (environment == "dev" and parsed.scheme == "http" and loopback))
    ):
        raise InfisicalError("INFISICAL_SITE_URL must use HTTPS (HTTP loopback is allowed only in Infisical dev)")
    return f"{parsed.scheme}://{parsed.netloc}"


def validate_supabase_url(raw: str) -> str:
    """Validate the destination before the Supabase API key is sent in a request."""
    try:
        parsed = urlsplit(raw.strip())
        parsed.port
    except ValueError:
        raise ValueError("Supabase project URL is invalid") from None
    host = (parsed.hostname or "").lower()
    loopback = host in {"localhost", "127.0.0.1", "::1", "host.docker.internal"}
    environment = os.environ.get("INFISICAL_ENV", "").strip()
    if (
        not host
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or not (parsed.scheme == "https" or (environment == "dev" and parsed.scheme == "http" and loopback))
    ):
        raise ValueError("Supabase project URL must use HTTPS (HTTP loopback is allowed only in Infisical dev)")
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


def validate_mongodb_uri(raw: str) -> bool:
    """Validate a MongoDB URI and return whether the driver must force TLS."""
    try:
        uri = raw.strip()
        parsed = urlsplit(uri)
        options = parse_qsl(parsed.query, keep_blank_values=True)
    except ValueError:
        raise ValueError("MongoDB connection URI is invalid") from None
    if parsed.scheme not in {"mongodb", "mongodb+srv"} or not parsed.netloc or parsed.fragment:
        raise ValueError("MongoDB connection URI must use mongodb:// or mongodb+srv://")

    authority = parsed.netloc.rsplit("@", 1)[-1]
    def hostname(endpoint: str) -> str:
        if endpoint.startswith("["):
            closing = endpoint.find("]")
            if closing <= 0:
                return ""
            host, suffix = endpoint[1:closing], endpoint[closing + 1:]
            if suffix and (
                not re.fullmatch(r":[0-9]{1,5}", suffix)
                or not 1 <= int(suffix[1:]) <= 65535
            ):
                return ""
        else:
            if endpoint.count(":") > 1:
                return ""
            host, separator, port = endpoint.partition(":")
            if separator and (not port.isdigit() or not 1 <= int(port) <= 65535):
                return ""
        return host.lower().rstrip(".")

    hosts = [hostname(endpoint) for endpoint in authority.split(",")]
    if not all(hosts):
        raise ValueError("MongoDB connection URI contains an invalid address")

    tls_options = []
    insecure_options = {"tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames"}
    for name, value in options:
        name, value = name.lower(), value.lower()
        if name in {"tls", "ssl"}:
            if value not in {"true", "false"}:
                raise ValueError("MongoDB URI TLS option must be true or false")
            tls_options.append(value)
        elif name in insecure_options:
            if value not in {"true", "false"}:
                raise ValueError("MongoDB certificate validation options must be true or false")
            if value == "true":
                raise ValueError("MongoDB TLS certificate and hostname validation cannot be disabled")
    if len(set(tls_options)) > 1:
        raise ValueError("MongoDB URI contains conflicting TLS options")

    tls_value = tls_options[0] if tls_options else None
    scheme_uses_tls = parsed.scheme == "mongodb+srv"
    loopback_hosts = {"localhost", "127.0.0.1", "::1", "host.docker.internal"}
    local_dev = os.environ.get("INFISICAL_ENV", "").strip() == "dev" and all(host in loopback_hosts for host in hosts)
    if tls_value == "false":
        if scheme_uses_tls or not local_dev:
            raise ValueError("Remote MongoDB connections must use TLS")
        return False
    if tls_value == "true" or scheme_uses_tls:
        return False
    return not local_dev


def _project_config() -> dict:
    path = Path(os.environ.get("INFISICAL_CONFIG", Path(__file__).resolve().parents[2] / ".infisical.json"))
    try:
        config = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        raise InfisicalError(f"Cannot read {path}: {e}")
    if not isinstance(config, dict):
        raise InfisicalError(f"{path} must contain a JSON object")
    project = config.get("workspaceId")
    if not isinstance(project, str) or not project.strip():
        raise InfisicalError(f"{path} must contain workspaceId")
    secret_path = config.get("secretsPath")
    parts = secret_path.split("/")[1:] if isinstance(secret_path, str) and secret_path.startswith("/") else []
    if not parts or any(not part or part in {".", ".."} for part in parts):
        raise InfisicalError(f"{path} must contain a non-root absolute secretsPath")
    return config

class InfisicalStore:
    """Reads key values with a read-only machine identity (Universal Auth, project role Viewer)."""

    def __init__(self, *, environment: str):
        cfg = _project_config()
        site_url = os.environ.get("INFISICAL_SITE_URL", "").strip()
        if not site_url:
            raise InfisicalError("INFISICAL_SITE_URL is not set in Infisical")
        if environment not in {"dev", "staging", "prod"}:
            raise InfisicalError("INFISICAL_ENV is missing or invalid; select dev, staging, or prod")
        self.env = environment
        self.site = _infisical_site_url(site_url, environment)
        self.project = cfg["workspaceId"].strip()
        self.parent = cfg["secretsPath"]
        self._token: Optional[str] = None
        self._auth_lock = asyncio.Lock()

    async def _auth(self, client: httpx.AsyncClient) -> dict:
        if not self._token:
            async with self._auth_lock:
                if not self._token:
                    cid, secret = os.environ.get("INFISICAL_CLIENT_ID"), os.environ.get("INFISICAL_CLIENT_SECRET")
                    if not (cid and secret and self.project):
                        raise InfisicalError("INFISICAL_CLIENT_ID / INFISICAL_CLIENT_SECRET are not set (machine identity)")
                    try:
                        res = await client.post(f"{self.site}/api/v1/auth/universal-auth/login",
                                                json={"clientId": cid, "clientSecret": secret})
                    except httpx.HTTPError as exc:
                        raise InfisicalError(f"Infisical login request failed ({type(exc).__name__})") from None
                    if res.status_code != 200:
                        raise InfisicalError(f"Infisical login failed (HTTP {res.status_code})")
                    try:
                        token = res.json()["accessToken"]
                    except (ValueError, KeyError, TypeError):
                        raise InfisicalError("Infisical login returned an invalid response") from None
                    if not isinstance(token, str) or not token:
                        raise InfisicalError("Infisical login returned an invalid response")
                    self._token = token
        return {"Authorization": f"Bearer {self._token}"}

    async def _call(self, method: str, url: str, **kw) -> httpx.Response:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
            for attempt in (1, 2):
                headers = await self._auth(client)
                try:
                    res = await client.request(method, f"{self.site}{url}", headers=headers, **kw)
                except httpx.HTTPError as exc:
                    raise InfisicalError(f"Infisical request failed ({type(exc).__name__})") from None
                if res.status_code == 401 and attempt == 1:
                    async with self._auth_lock:
                        if headers["Authorization"] == f"Bearer {self._token}":
                            self._token = None  # clear only the token that received the 401
                    continue
                return res
        return res

    def _scope(self, path: str) -> dict:
        return {"workspaceId": self.project, "environment": self.env, "secretPath": path}

    async def read_folder(self, path: str) -> dict[str, str]:
        """All secrets directly in one folder, as {KEY: value}. Missing folder -> {}."""
        res = await self._call("GET", "/api/v3/secrets/raw", params=self._scope(path))
        if res.status_code == 404:
            return {}
        if res.status_code != 200:
            raise InfisicalError(f"Infisical read of {path} failed (HTTP {res.status_code})")
        try:
            secrets = res.json().get("secrets", [])
        except (ValueError, AttributeError):
            raise InfisicalError("Infisical returned an invalid secrets response") from None
        if not isinstance(secrets, list):
            raise InfisicalError("Infisical returned an invalid secrets response")
        return {
            item["secretKey"]: item.get("secretValue", "")
            for item in secrets
            if isinstance(item, dict) and item.get("secretKey")
        }


# --- Connection records (key names only) in the data volume ---------------------------------

class RecordFile:
    """connections.json in ADMIN_DATA_DIR (a persistent volume in Docker)."""

    def __init__(self):
        self._lock = asyncio.Lock()

    def path(self) -> Path:
        return admin_data_dir() / "connections.json"

    def _read(self) -> dict:
        try:
            data = json.loads(self.path().read_text())
        except FileNotFoundError:
            return {}
        except ValueError as e:
            raise InfisicalError(f"{self.path()} is not valid JSON: {e}")
        if not isinstance(data, dict):
            raise InfisicalError(f"{self.path()} must contain a JSON object")
        return data

    def _write(self, data: dict) -> None:
        write_private_json(self.path(), data)

    async def list(self) -> list[Connection]:
        async with self._lock:
            out = []
            for conn_id, record in self._read().items():
                if not isinstance(record, dict) or "id" in record:
                    logger.warning("Skipping invalid connection record id=%s error_type=invalid_record_shape", conn_id)
                    continue
                try:
                    out.append(Connection(id=conn_id, **record))
                except ValidationError as exc:
                    logger.warning("Skipping invalid connection record id=%s error_type=%s", conn_id, type(exc).__name__)
                    continue  # a hand-edited, malformed record is skipped rather than breaking the panel
            return out

    async def put(self, conn: Connection, create: bool) -> None:
        async with self._lock:
            data = self._read()
            data[conn.id] = conn.model_dump(exclude={"id"})
            self._write(data)

    async def delete(self, conn_id: str) -> None:
        async with self._lock:
            data = self._read()
            data.pop(conn_id, None)
            self._write(data)

# --- Resolving key names to values ------------------------------------------------------------

VALUES_TTL_SECONDS = 300
RESOLVE_CONCURRENCY = 8
_values: dict[str, tuple[float, dict[str, str]]] = {}  # folder path -> (fetched_at, {KEY: value})
_values_generation = 0
_values_locks: dict[str, tuple[asyncio.Lock, int]] = {}
_values_locks_guard = asyncio.Lock()


@asynccontextmanager
async def _values_lock_for(path: str) -> AsyncIterator[None]:
    async with _values_locks_guard:
        entry = _values_locks.get(path)
        lock, users = entry if entry is not None else (asyncio.Lock(), 0)
        _values_locks[path] = (lock, users + 1)
    try:
        async with lock:
            yield
    finally:
        async with _values_locks_guard:
            lock, users = _values_locks[path]
            if users == 1:
                _values_locks.pop(path)
            else:
                _values_locks[path] = (lock, users - 1)

def _split(ref: str) -> tuple[str, str]:
    """'KEY' -> (admin folder, KEY); 'sub/dir/KEY' -> (admin folder/sub/dir, KEY)."""
    parent = store().parent.rstrip("/")
    folder, _, key = ref.rpartition("/")
    return (f"{parent}/{folder}" if folder else (parent or "/")), key

async def _folder_values(path: str) -> dict[str, str]:
    async with _values_lock_for(path):
        while True:
            hit = _values.get(path)
            if hit and time.monotonic() - hit[0] < VALUES_TTL_SECONDS:
                return hit[1]
            generation = _values_generation
            values = await store().read_folder(path)
            if generation != _values_generation:
                continue
            _values[path] = (time.monotonic(), values)
            return values

async def resolve(conn: Connection) -> Connection:
    """Fills conn.config from Infisical; sets conn.error (and leaves config empty) if a key is missing."""
    config, missing = {}, []
    for field, ref in conn.keys.items():
        path, key = _split(ref)
        value = (await _folder_values(path)).get(key)
        if value:
            config[field] = value
        else:
            missing.append(ref)
    if missing:
        return conn.model_copy(update={"config": {}, "error": f"Not found in Infisical: {', '.join(missing)}"})
    return conn.model_copy(update={"config": config, "error": None})


async def resolve_secret_ref(ref: str) -> Optional[str]:
    """Resolve one Infisical key reference without persisting or logging its value."""
    if not _valid_key_ref(ref):
        raise ValueError("Not an Infisical key name (use KEY or sub/folder/KEY)")
    path, key = _split(ref)
    return (await _folder_values(path)).get(key) or None

def forget_values() -> None:
    global _values_generation
    _values_generation += 1
    _values.clear()


async def _resolve_many(connections: list[Connection]) -> list[Connection]:
    semaphore = asyncio.Semaphore(RESOLVE_CONCURRENCY)

    async def bounded_resolve(conn: Connection) -> Connection:
        async with semaphore:
            return await resolve(conn)

    return await asyncio.gather(*(bounded_resolve(conn) for conn in connections))

# --- Cached registry used by the rest of the app --------------------------------------------

_store: Optional[InfisicalStore] = None          # values (read-only)
_record_store: RecordFile = RecordFile()          # records (key names only)
_cache: Optional[dict[str, Connection]] = None
_registry_lock = asyncio.Lock()

def store() -> InfisicalStore:
    global _store
    if _store is None:
        _store = InfisicalStore(environment=os.environ.get("INFISICAL_ENV", "").strip())
    return _store

async def reload() -> list[Connection]:
    """Re-reads records and drops cached values (picks up value changes made in Infisical)."""
    global _cache
    async with _registry_lock:
        forget_values()
        _cache = {c.id: c for c in await _record_store.list()}
        records = list(_cache.values())
    return await _resolve_many(records)

async def _records_locked() -> dict[str, Connection]:
    global _cache
    if _cache is None:
        _cache = {c.id: c for c in await _record_store.list()}
    return _cache

async def _records() -> dict[str, Connection]:
    async with _registry_lock:
        return dict(await _records_locked())

async def list_connections(provider: Optional[str] = None, category: Optional[str] = None) -> list[Connection]:
    """Resolved connections (config filled, or error set)."""
    conns = sorted((await _records()).values(), key=lambda c: (c.provider, c.name.lower()))
    selected = [c for c in conns
                if (provider is None or c.provider == provider)
                and (category is None or PROVIDERS[c.provider].category == category)]
    return await _resolve_many(selected)

async def get_connection(conn_id: str) -> Optional[Connection]:
    conn = (await _records()).get(conn_id)
    return await resolve(conn) if conn else None

async def check_input(data: ConnectionInput) -> Connection:
    """Validated, freshly resolved candidate (raises ValueError if a key name is missing in Infisical)."""
    forget_values()  # the admin may have just added the keys in Infisical
    conn = await resolve(Connection(id="candidate", provider=data.provider, name=data.name.strip(),
                                    keys=validate_input(data)))
    if conn.error:
        raise ValueError(f"{conn.error} (folder {store().parent})")
    if conn.provider == "supabase":
        validate_supabase_url(conn.config["url"])
    elif conn.provider == "mongodb":
        validate_mongodb_uri(conn.config["uri"])
    return conn

async def add_connection(data: ConnectionInput) -> Connection:
    candidate = await check_input(data)
    conn = candidate.model_copy(update={"id": uuid.uuid4().hex[:12]})
    async with _registry_lock:
        records = await _records_locked()
        await _record_store.put(conn, create=True)
        records[conn.id] = conn.model_copy(update={"config": {}, "error": None})
    return conn

async def set_status(conn_id: str, status: ConnectionStatus) -> Optional[Connection]:
    async with _registry_lock:
        records = await _records_locked()
        if conn_id not in records:
            return None
        updated = records[conn_id].model_copy(update={"status": status})
        await _record_store.put(updated, create=False)
        records[conn_id] = updated
    return await resolve(updated)

async def delete_connection(conn_id: str) -> bool:
    async with _registry_lock:
        records = await _records_locked()
        if conn_id not in records:
            return False
        await _record_store.delete(conn_id)
        records.pop(conn_id, None)
        return True
