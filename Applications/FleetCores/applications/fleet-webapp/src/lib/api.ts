import {
  getBusinessAccessToken,
  loadBusinessSession,
  refreshBusinessSession,
} from '@zolexora/auth-client/business-session';
import { expireSession, getActiveOrgId, getPersonalToken } from './session';
import { AUTH_SERVICE_PUBLIC_URL, runtimeEnv } from './runtime';

export class ApiError extends Error {
  status: number;
  missingPermission?: string | null;

  constructor(message: string, status: number, missingPermission?: string | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.missingPermission = missingPermission;
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getApiBaseUrl(): string {
  return runtimeEnv('VITE_API_BASE_URL');
}

async function resolveBearerToken(): Promise<{ token: string | null; isBusiness: boolean }> {
  const authUrl = AUTH_SERVICE_PUBLIC_URL();
  if (authUrl && loadBusinessSession()) {
    const token = await getBusinessAccessToken(authUrl);
    if (token) return { token, isBusiness: true };
  }
  return { token: getPersonalToken(), isBusiness: false };
}

async function resolveRetryTokenAfter401(
  sentToken: string | null,
  isBusiness: boolean,
): Promise<string | null> {
  if (!isBusiness) return null;
  const current = loadBusinessSession();
  if (!current) return null;
  // Another in-flight request or proactive timer may have already rotated the token.
  if (current.access_token && current.access_token !== sentToken) {
    return current.access_token;
  }
  const refreshed = await refreshBusinessSession(AUTH_SERVICE_PUBLIC_URL()).catch(() => null);
  return refreshed?.access_token ?? null;
}

function applyTenantHeader(headers: Headers, isBusiness: boolean, endpoint: string): void {
  if (isBusiness && endpoint.startsWith('/api/v1/auth/bootstrap')) return;
  const activeOrgId = getActiveOrgId();
  if (activeOrgId && UUID_REGEX.test(activeOrgId) && !headers.has('X-Organization-Id')) {
    headers.set('X-Organization-Id', activeOrgId);
  }
}

export async function apiClient<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const baseUrl = getApiBaseUrl();
  const { token, isBusiness } = await resolveBearerToken();
  const buildHeaders = (bearer: string | null) => {
    const headers = new Headers(options.headers || {});
    // Let the browser set the multipart boundary for uploads
    if (!(options.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }
    if (bearer) {
      headers.set('Authorization', `Bearer ${bearer}`);
    }
    applyTenantHeader(headers, isBusiness, endpoint);
    return headers;
  };

  let response = await fetch(`${baseUrl}${endpoint}`, {
    ...options,
    headers: buildHeaders(token),
  });

  if (response.status === 401) {
    const retryToken = await resolveRetryTokenAfter401(token, isBusiness);
    if (retryToken) {
      response = await fetch(`${baseUrl}${endpoint}`, {
        ...options,
        headers: buildHeaders(retryToken),
      });
    }
  }

  if (response.status === 401) {
    expireSession('all');
  }

  if (!response.ok) {
    let errorDetail = 'API request failed';
    try {
      const errorJson = await response.json();
      errorDetail = errorJson.error?.message || errorJson.detail || errorDetail;
    } catch {
      // ignore
    }
    throw new ApiError(errorDetail, response.status, response.headers.get('X-Missing-Permission'));
  }

  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return undefined as T;
  }
  return response.json();
}

export async function fetchAllPages<T>(
  endpoint: string,
  pageSize = 1000,
  maxPages = Number.POSITIVE_INFINITY,
): Promise<T[]> {
  const results: T[] = [];
  const sep = endpoint.includes('?') ? '&' : '?';
  for (let page = 0; page < maxPages; page += 1) {
    const skip = page * pageSize;
    const batch = await apiClient<T[]>(`${endpoint}${sep}skip=${skip}&limit=${pageSize}`);
    results.push(...batch);
    if (batch.length < pageSize) break;
  }
  return results;
}

export async function downloadApiBlob(endpoint: string, fallbackFilename: string): Promise<void> {
  const baseUrl = getApiBaseUrl();
  const { token, isBusiness } = await resolveBearerToken();
  const buildHeaders = (bearer: string | null) => {
    const headers = new Headers();
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
    applyTenantHeader(headers, isBusiness, endpoint);
    return headers;
  };

  let response = await fetch(`${baseUrl}${endpoint}`, { headers: buildHeaders(token) });

  if (response.status === 401) {
    const retryToken = await resolveRetryTokenAfter401(token, isBusiness);
    if (retryToken) {
      response = await fetch(`${baseUrl}${endpoint}`, { headers: buildHeaders(retryToken) });
    }
  }

  if (response.status === 401) {
    expireSession('all');
  }

  if (!response.ok) {
    let errorDetail = 'Download failed';
    try {
      const errorJson = await response.json();
      errorDetail = errorJson.error?.message || errorJson.detail || errorDetail;
    } catch {
      // ignore
    }
    throw new Error(errorDetail);
  }

  const disposition = response.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
