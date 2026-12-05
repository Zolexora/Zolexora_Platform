import { config } from './config';
import { storage } from './storage';
import type { BusinessSession } from '../types/fleetcores';

export class AuthApiError extends Error {
  constructor(message: string, public code: string, public status: number) {
    super(message);
    this.name = 'AuthApiError';
  }
}

export type UnifiedLoginResult =
  | { status: 'signed_in'; mode: 'business'; session: BusinessSession }
  | { status: 'signed_in'; mode: 'personal'; token: string }
  | { status: 'mfa_required'; mfa_ticket: string };

interface SessionResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_id: string;
  customToken?: string;
  org: { zolexora_org_id: string; name: string; role: string | null } | null;
}

function toSession(res: SessionResponse): BusinessSession {
  return {
    access_token: res.access_token,
    refresh_token: res.refresh_token,
    expires_at: Date.now() + res.expires_in * 1000,
    session_id: res.session_id,
    org: res.org ?? { zolexora_org_id: '', name: '', role: null },
  };
}

async function persistAuthResponse(res: SessionResponse): Promise<UnifiedLoginResult> {
  const token = res.access_token || res.customToken;
  if (!token) {
    throw new AuthApiError('Auth service did not return a valid session token.', 'NO_SESSION', 500);
  }
  if (res.org?.zolexora_org_id) {
    const session = toSession(res);
    await storage.setBusinessSession(session);
    return { status: 'signed_in', mode: 'business', session };
  }
  await storage.clearSession();
  await storage.setPersonalToken(token);
  return { status: 'signed_in', mode: 'personal', token };
}

async function authFetch<T>(
  path: string,
  init: { method?: string; token?: string; body?: unknown; turnstile?: string; headers?: Record<string, string> } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.turnstile) headers['CF-Turnstile-Token'] = init.turnstile;

  const res = await fetch(`${config.authServiceUrl()}${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new AuthApiError(
      data.message || data.error?.message || `Auth request failed (${res.status})`,
      data.code || data.error?.code || 'UNKNOWN',
      res.status,
    );
  }
  return data as T;
}

const FLEETCORES_PRODUCT = 'fleetcores';
let refreshPromise: Promise<BusinessSession | null> | null = null;

export const authApi = {
  /** Unified v2 Track 1 login (email, mobile phone, or @zolexora.com ID) for user, organisation, and scoped member accounts. */
  async unifiedLogin(params: {
    identifier: string;
    password: string;
    turnstileToken?: string;
  }): Promise<UnifiedLoginResult> {
    const res = await authFetch<any>('/api/v1/auth/login', {
      turnstile: params.turnstileToken,
      body: {
        product: FLEETCORES_PRODUCT,
        identifier: params.identifier.trim(),
        password: params.password,
        turnstile_token: params.turnstileToken,
      },
    });
    if (res.mfa_required && res.mfa_ticket) {
      return { status: 'mfa_required', mfa_ticket: res.mfa_ticket };
    }
    return persistAuthResponse(res as SessionResponse);
  },

  async verifyMfa(mfaTicket: string, code: string): Promise<UnifiedLoginResult> {
    const raw = await authFetch<SessionResponse>('/api/v1/auth/mfa/verify', {
      body: { mfa_ticket: mfaTicket, code: code.trim() },
    });
    return persistAuthResponse(raw);
  },

  /** Single-flight refresh token rotation. */
  async refreshSession(): Promise<BusinessSession | null> {
    const current = await storage.getBusinessSession();
    if (!current?.refresh_token) return null;
    if (!refreshPromise) {
      refreshPromise = authFetch<SessionResponse>('/api/v1/auth/token/refresh', {
        body: { refresh_token: current.refresh_token },
      })
        .then(async (r) => {
          const next = toSession({ ...r, org: r.org ?? current.org });
          await storage.setBusinessSession(next);
          return next;
        })
        .catch(async (err) => {
          if (err instanceof AuthApiError && err.status < 500) {
            await storage.clearSession();
            return null;
          }
          throw err;
        })
        .finally(() => {
          refreshPromise = null;
        });
    }
    return refreshPromise;
  },

  async getValidAccessToken(): Promise<string | null> {
    const session = await storage.getBusinessSession();
    if (!session) return (await storage.getPersonalToken()) ?? (await storage.getToken());
    if (session.expires_at - Date.now() > 60_000) return session.access_token;
    const refreshed = await this.refreshSession().catch(() => null);
    return refreshed?.access_token ?? session.access_token;
  },

  async logout(): Promise<void> {
    const session = await storage.getBusinessSession();
    const token = session?.access_token ?? (await storage.getPersonalToken());
    await storage.clearSession();
    if (token) {
      await authFetch('/api/v1/auth/tokens/revoke', {
        token,
        body: { revocation_type: 'single_token', reason: 'user_logout' },
      }).catch(() => {});
    }
  },
};
