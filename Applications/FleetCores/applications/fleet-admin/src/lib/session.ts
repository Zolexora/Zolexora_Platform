import { SESSION_EXPIRED_EVENT, SESSION_STORAGE_KEY } from '@zolexora/auth-client';

/** Removes legacy localStorage admin session keys so tokens remain tab-scoped. */
function purgeLegacyAdminSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore storage restrictions
  }
}

/** The Zolexora auth-service session token saved by ZolexoraAuthProvider (tab-scoped). */
export function getSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  purgeLegacyAdminSession();
  try {
    return JSON.parse(window.sessionStorage.getItem(SESSION_STORAGE_KEY) || 'null')?.token ?? null;
  } catch {
    return null;
  }
}

/** Tells ZolexoraAuthProvider the session is no longer valid (it clears it and signs out). */
export function expireSession(): void {
  if (typeof window === 'undefined') return;
  purgeLegacyAdminSession();
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
}
