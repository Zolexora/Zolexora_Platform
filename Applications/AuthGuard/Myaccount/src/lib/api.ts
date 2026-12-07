import { getAuthBaseUrl } from './env';

export interface StoredSession {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  account: {
    uid: string;
    account_type: 'user' | 'organisation' | 'member';
    zolexora_id: string;
    display_name: string | null;
    legal_name?: string | null;
    email?: string | null;
    phone_number?: string | null;
    avatar_url?: string | null;
    product_scope?: string | null;
  };
  org?: {
    id: string;
    zolexora_org_id: string;
    name: string;
    legal_name?: string | null;
    role?: string;
    business_kind?: string | null;
    status: string;
  } | null;
}

const SESSION_KEY = 'zolexora_myaccount_session_v2';

export function readSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    return parsed?.access_token && parsed?.refresh_token ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSession(res: any): StoredSession | null {
  if (!res?.access_token || !res?.refresh_token || !res?.account) return null;
  const s: StoredSession = {
    access_token: res.access_token,
    refresh_token: res.refresh_token,
    expires_at: Date.now() + (Number(res.expires_in) || 900) * 1000,
    account: res.account,
    org: res.org ?? null,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  window.dispatchEvent(new Event('zolexora-session-changed'));
  return s;
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
  window.dispatchEvent(new Event('zolexora-session-changed'));
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let inflightRefresh: Promise<StoredSession | null> | null = null;

async function refreshStoredSession(): Promise<StoredSession | null> {
  if (inflightRefresh) return inflightRefresh;
  const current = readSession();
  if (!current?.refresh_token) return null;

  inflightRefresh = (async () => {
    try {
      const res = await fetch(`${getAuthBaseUrl()}/api/v1/auth/token/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: current.refresh_token }),
      });
      if (!res.ok) {
        clearSession();
        return null;
      }
      const data = await res.json();
      return writeSession(data);
    } catch {
      return null;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

export async function apiRequest<T = any>(
  path: string,
  opts: { method?: string; body?: unknown; auth?: boolean; bearerToken?: string } = {},
): Promise<T> {
  const base = getAuthBaseUrl();
  const useAuth = opts.auth !== false;
  let session = useAuth ? readSession() : null;
  if (useAuth && session && Date.now() > session.expires_at - 15_000) {
    session = (await refreshStoredSession()) ?? session;
  }

  const doFetch = (token?: string) => {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.bearerToken) headers['Authorization'] = `Bearer ${opts.bearerToken}`;
    else if (useAuth && token) headers['Authorization'] = `Bearer ${token}`;
    return fetch(`${base}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  };

  let res = await doFetch(session?.access_token);
  if (res.status === 401 && useAuth && session?.refresh_token) {
    const refreshed = await refreshStoredSession();
    if (refreshed?.access_token) {
      res = await doFetch(refreshed.access_token);
    }
  }

  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { message: text };
  }

  if (!res.ok) {
    throw new ApiError(
      res.status,
      json?.code || json?.error?.code || 'REQUEST_FAILED',
      json?.message || json?.error?.message || `Request failed (${res.status})`,
    );
  }
  return json as T;
}
