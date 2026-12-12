import { Platform } from 'react-native';
import { config } from './config';
import { randomBase64Url, sha256Base64Url } from './pkce';
import { storage } from './storage';
import type { BusinessSession } from '../types/fleetcores';

export class AuthApiError extends Error {
  constructor(message: string, public code: string, public status: number) {
    super(message);
    this.name = 'AuthApiError';
  }
}

interface SessionResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_id: string;
  org: { zolexora_org_id: string; name: string; role: string | null } | null;
}

const FLEETCORES_PRODUCT = 'fleetcores';
// Keep pending PKCE state valid up to 24h so an idle MyAccount tab can still complete sign-in.
const PKCE_PENDING_TTL_MS = 24 * 60 * 60 * 1000;
let refreshPromise: Promise<BusinessSession | null> | null = null;

function toSession(res: SessionResponse): BusinessSession {
  return {
    access_token: res.access_token,
    refresh_token: res.refresh_token,
    expires_at: Date.now() + res.expires_in * 1000,
    session_id: res.session_id,
    org: res.org ?? { zolexora_org_id: '', name: '', role: null },
  };
}

async function persistBusinessSession(res: SessionResponse): Promise<BusinessSession> {
  if (!res.access_token || !res.refresh_token) {
    throw new AuthApiError('Auth service did not return a valid session token.', 'NO_SESSION', 500);
  }
  if (!res.org?.zolexora_org_id) {
    await storage.clearSession();
    throw new AuthApiError(
      'Zolexora Fleetcores Corporate requires a Business Account or scoped Fleetcores member account.',
      'BUSINESS_REQUIRED',
      403,
    );
  }
  const session = toSession(res);
  await storage.setBusinessSession(session);
  return session;
}

async function authFetch<T>(
  path: string,
  init: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers.Authorization = `Bearer ${init.token}`;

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

function getOAuthRedirectOrigin(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const { protocol, hostname, port } = window.location;
    const canonicalHost = hostname === '127.0.0.1' ? 'localhost' : hostname;
    return `${protocol}//${canonicalHost}${port ? `:${port}` : ''}`;
  }
  return config.oauthRedirectOrigin();
}

export const authApi = {
  /** Builds MyAccount OAuth2 + PKCE authorize URL and stores verifier/state for callback verification. */
  async startMyAccountOAuth(
    mode: 'login' | 'signup' = 'login',
    prompt?: 'login',
  ): Promise<{
    url: string;
    state: string;
    redirectUri: string;
  }> {
    const myAccountBase = config.myAccountUrl();
    const origin = getOAuthRedirectOrigin();
    const redirectUri = `${origin}/auth/callback`;

    const verifier = randomBase64Url(48);
    const challenge = sha256Base64Url(verifier);
    const state = randomBase64Url(24);

    await storage.setOAuthPkce({
      verifier,
      state,
      redirectUri,
      createdAt: Date.now(),
    });

    const dest = new URL(`${myAccountBase}/authentication`);
    dest.searchParams.set('product', FLEETCORES_PRODUCT);
    dest.searchParams.set('redirect_uri', redirectUri);
    dest.searchParams.set('code_challenge', challenge);
    dest.searchParams.set('code_challenge_method', 'S256');
    dest.searchParams.set('state', state);
    dest.searchParams.set('return_to', origin);
    dest.searchParams.set('mode', mode);
    if (prompt) dest.searchParams.set('prompt', prompt);

    return { url: dest.toString(), state, redirectUri };
  },

  /** Exchanges an OAuth2 authorization code from MyAccount for a Fleetcores business session. */
  async completeOAuthSignIn(
    code: string,
    state?: string | null,
    expectedRedirectUri?: string,
  ): Promise<BusinessSession> {
    if (!code) {
      throw new AuthApiError('Authorization code is missing.', 'OAUTH_MISSING_CODE', 400);
    }

    const pending = await storage.getOAuthPkce();
    await storage.clearOAuthPkce();

    if (!pending) {
      throw new AuthApiError('Missing PKCE session state. Please start sign-in again.', 'OAUTH_NO_STATE', 400);
    }
    if (!state || pending.state !== state) {
      throw new AuthApiError('OAuth state mismatch. Please start sign-in again.', 'OAUTH_STATE_MISMATCH', 400);
    }
    const stateAge = Date.now() - pending.createdAt;
    if (!Number.isFinite(pending.createdAt) || stateAge < 0 || stateAge > PKCE_PENDING_TTL_MS) {
      throw new AuthApiError('OAuth sign-in expired. Please start sign-in again.', 'OAUTH_STATE_EXPIRED', 400);
    }
    const redirectUri = expectedRedirectUri || pending.redirectUri;
    if (redirectUri !== pending.redirectUri) {
      throw new AuthApiError('OAuth redirect URI mismatch. Please start sign-in again.', 'OAUTH_REDIRECT_MISMATCH', 400);
    }

    const raw = await authFetch<SessionResponse>('/api/v1/oauth/token', {
      body: {
        grant_type: 'authorization_code',
        code,
        code_verifier: pending.verifier,
        redirect_uri: redirectUri,
      },
    });
    return persistBusinessSession(raw);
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
    if (!session) return null;
    if (session.expires_at - Date.now() > 60_000) return session.access_token;
    const refreshed = await this.refreshSession().catch(() => null);
    return refreshed?.access_token ?? null;
  },

  async logout(): Promise<void> {
    const session = await storage.getBusinessSession();
    const token = session?.access_token;
    await storage.clearSession();
    if (token) {
      await authFetch('/api/v1/auth/tokens/revoke', {
        token,
        body: { revocation_type: 'single_token', reason: 'user_logout' },
      }).catch(() => {});
    }
  },
};
