import { SESSION_EXPIRED_EVENT, SESSION_STORAGE_KEY } from '@zolexora/auth-client';
import {
  BUSINESS_SESSION_EXPIRED_EVENT,
  BUSINESS_SESSION_STORAGE_KEY,
  loadBusinessSession,
} from '@zolexora/auth-client/business-session';

const BOOTSTRAP_CACHE_KEY = 'zolexora_fleetcores_bootstrap_cache';
export const ACTIVE_ORG_STORAGE_KEY = 'zolexora_active_org_id';

/** Removes legacy localStorage auth keys so sessions always stay scoped to the active browser tab. */
export function purgeLegacyLocalSessions(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    window.localStorage.removeItem(BUSINESS_SESSION_STORAGE_KEY);
    window.localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY);
  } catch {
    // ignore storage restrictions
  }
}

export function getActiveOrgId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(ACTIVE_ORG_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setActiveOrgId(orgId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(ACTIVE_ORG_STORAGE_KEY);
    if (orgId) {
      window.sessionStorage.setItem(ACTIVE_ORG_STORAGE_KEY, orgId);
    } else {
      window.sessionStorage.removeItem(ACTIVE_ORG_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

/** The active bearer token for Fleetcores API calls (business session preferred, personal Track 1 fallback). */
export function getSessionToken(): string | null {
  const biz = loadBusinessSession();
  if (biz?.access_token) return biz.access_token;
  return getPersonalToken();
}

/** The Track 1 personal Zolexora account token saved by ZolexoraAuthProvider (tab-scoped). */
export function getPersonalToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return JSON.parse(window.sessionStorage.getItem(SESSION_STORAGE_KEY) || 'null')?.token ?? null;
  } catch {
    return null;
  }
}

export interface BootstrapCacheEntry<T> {
  token?: string;
  orgId?: string | null;
  data: T;
  savedAt?: number;
}

export function loadBootstrapCacheEntry<T>(token: string | null, orgId: string | null): BootstrapCacheEntry<T> | undefined {
  if (!token || typeof window === 'undefined') return undefined;
  try {
    const raw = sessionStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as BootstrapCacheEntry<T>;
    if (parsed.token !== token || !parsed.data) return undefined;
    if (orgId && parsed.orgId && parsed.orgId !== orgId) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function loadBootstrapCache<T>(token: string | null, orgId: string | null): T | undefined {
  return loadBootstrapCacheEntry<T>(token, orgId)?.data;
}

export function saveBootstrapCache(token: string | null, orgId: string | null, data: unknown): void {
  if (!token || typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(BOOTSTRAP_CACHE_KEY, JSON.stringify({ token, orgId, data, savedAt: Date.now() }));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearBootstrapCache(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(BOOTSTRAP_CACHE_KEY);
  } catch {
    // ignore
  }
}

/** Notifies auth providers that the active business/personal session is no longer valid. */
export function expireSession(mode: 'business' | 'all' = 'all'): void {
  clearBootstrapCache();
  if (loadBusinessSession()) {
    window.dispatchEvent(new CustomEvent(BUSINESS_SESSION_EXPIRED_EVENT));
  }
  if (mode === 'all') {
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
  }
}
