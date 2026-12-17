import { config } from './config';
import { authApi } from './authApi';
import { storage } from './storage';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export function isConflictError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 409;
}

export function isRateLimitError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 429;
}

let onUnauthorized: (() => void) | null = null;
/** AuthProvider registers this so an expired/revoked session signs the user out. */
export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function send(path: string, options: RequestInit, token: string | null): Promise<Response> {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string>),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Backend expects the FleetCores organisation UUID (resolved via bootstrap), never a ZX-ORG handle.
  const activeOrgId = await storage.getActiveOrgId();
  if (activeOrgId && UUID_REGEX.test(activeOrgId) && !headers['X-Organization-Id']) {
    headers['X-Organization-Id'] = activeOrgId;
  }
  return fetch(`${config.apiBaseUrl()}${path}`, { ...options, headers });
}

/** Calls the Fleetcores backend with a fresh ES256 business session token (retrying once on 401 via refresh). */
export async function apiClient<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const token = await authApi.getValidAccessToken();
  if (!token) {
    onUnauthorized?.();
    throw new ApiError('Session expired. Please sign in again.', 401);
  }

  let response = await send(path, options, token);

  if (response.status === 401) {
    const latest = await storage.getBusinessSession();
    if (latest?.access_token && latest.access_token !== token) {
      response = await send(path, options, latest.access_token);
    } else {
      const refreshed = await authApi.refreshSession().catch(() => null);
      if (refreshed?.access_token) {
        response = await send(path, options, refreshed.access_token);
      }
    }
  }

  if (response.status === 401) {
    await storage.clearSession();
    onUnauthorized?.();
  }

  if (!response.ok) {
    let detail = `Request failed with status ${response.status}`;
    const retryAfterRaw = response.headers.get('Retry-After');
    const retryAfterNum = retryAfterRaw ? Number(retryAfterRaw) : NaN;
    const retryAfterSeconds = Number.isFinite(retryAfterNum) && retryAfterNum > 0 ? retryAfterNum : undefined;
    try {
      const body = await response.json();
      const raw = body?.error?.message ?? body?.detail;
      if (typeof raw === 'string' && raw.trim()) {
        detail = raw;
      } else if (Array.isArray(raw) && raw.length > 0) {
        detail = raw.map((item) => item?.msg || JSON.stringify(item)).join('; ');
      } else if (raw && typeof raw === 'object') {
        detail = raw.message || JSON.stringify(raw);
      }
    } catch {
      // non-JSON error body
    }
    throw new ApiError(detail, response.status, retryAfterSeconds);
  }
  if (response.status === 204) return undefined as T;
  return response.json();
}
