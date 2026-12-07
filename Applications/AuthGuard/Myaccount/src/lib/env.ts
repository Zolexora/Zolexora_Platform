/// <reference types="vite/client" />

declare global {
  interface Window {
    __ENV__?: Record<string, string | undefined>;
  }
}

export function getPublicEnv(key: string): string {
  const fromWindow = typeof window !== 'undefined' ? window.__ENV__?.[key] : undefined;
  if (fromWindow && fromWindow.trim()) return fromWindow.trim();
  const fromMeta = (import.meta.env as Record<string, unknown>)[key];
  return typeof fromMeta === 'string' && fromMeta.trim() ? fromMeta.trim() : '';
}

export function getAuthBaseUrl(): string {
  const explicit = getPublicEnv('AUTH_SERVICE_PUBLIC_URL');
  if (explicit) return explicit.replace(/\/+$/, '');
  throw new Error('AUTH_SERVICE_PUBLIC_URL is not set in Infisical for AuthGuard.');
}

export function getTurnstileSiteKey(): string {
  return getPublicEnv('MYACCOUNT_TURNSTILE_SITE_KEY');
}

export function getFirebaseWebConfig() {
  const apiKey =
    getPublicEnv('MYACCOUNT_NEXT_PUBLIC_FIREBASE_API_KEY') ||
    getPublicEnv('NEXT_PUBLIC_FIREBASE_API_KEY') ||
    getPublicEnv('NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_API_KEY') ||
    getPublicEnv('VITE_FIREBASE_API_KEY');
  const authDomain =
    getPublicEnv('MYACCOUNT_NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN') ||
    getPublicEnv('NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN') ||
    getPublicEnv('NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_AUTH_DOMAIN') ||
    getPublicEnv('VITE_FIREBASE_AUTH_DOMAIN');
  const projectId =
    getPublicEnv('MYACCOUNT_NEXT_PUBLIC_FIREBASE_PROJECT_ID') ||
    getPublicEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID') ||
    getPublicEnv('VITE_FIREBASE_PROJECT_ID');
  const appId =
    getPublicEnv('MYACCOUNT_NEXT_PUBLIC_FIREBASE_APP_ID') ||
    getPublicEnv('NEXT_PUBLIC_FIREBASE_APP_ID') ||
    getPublicEnv('NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_APP_ID') ||
    getPublicEnv('VITE_FIREBASE_APP_ID');

  if (!apiKey || !authDomain || !projectId || !appId) return null;
  return { apiKey, authDomain, projectId, appId };
}
