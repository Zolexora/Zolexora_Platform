/**
 * Runtime config. In Docker, entrypoint-env.sh writes window.__ENV__ from the container
 * environment (Infisical); in `vite dev` the same keys come from the Infisical-injected env.
 * There are no fallbacks: a missing key is a configuration error.
 */
declare global {
  interface Window {
    __ENV__?: Record<string, string | undefined>;
  }
}

export function runtimeEnv(key: string): string {
  const fromWindow = typeof window !== 'undefined' ? window.__ENV__?.[key] : undefined;
  return (fromWindow ?? (import.meta.env as Record<string, string | undefined>)[key] ?? '').trim();
}

/** Keep local OAuth on one origin so sessionStorage-backed PKCE state survives the callback. */
export function getCanonicalAppOrigin(): string {
  if (typeof window === 'undefined') return '';
  const { protocol, hostname, port } = window.location;
  const canonicalHost = hostname === '127.0.0.1' ? 'localhost' : hostname;
  return `${protocol}//${canonicalHost}${port ? `:${port}` : ''}`;
}

import { getMyAccountUrl } from '@zolexora/auth-client';

export const AUTH_SERVICE_PUBLIC_URL = () =>
  (runtimeEnv('FLEETCORES_AUTH_SERVICE_PUBLIC_URL') || runtimeEnv('AUTH_SERVICE_PUBLIC_URL')).replace(/\/$/, '');
export const MYACCOUNT_PUBLIC_URL = () =>
  getMyAccountUrl(runtimeEnv('MYACCOUNT_PUBLIC_URL') || runtimeEnv('VITE_MYACCOUNT_PUBLIC_URL'));
export const TURNSTILE_SITE_KEY = () =>
  runtimeEnv('FLEETCORES_TURNSTILE_SITE_KEY') || runtimeEnv('TURNSTILE_SITE_KEY');

/** Firebase web app config (Track 1 Google / phone sign-in). Public, browser-safe values. */
export const FIREBASE_WEB_CONFIG = () => ({
  apiKey: runtimeEnv('NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_API_KEY'),
  authDomain: runtimeEnv('NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_AUTH_DOMAIN'),
  projectId: runtimeEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID'),
  appId: runtimeEnv('NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_APP_ID'),
});
