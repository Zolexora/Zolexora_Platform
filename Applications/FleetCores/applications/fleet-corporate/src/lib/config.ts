import Constants from 'expo-constants';

type ConfigKey =
  | 'apiBaseUrl'
  | 'authServiceUrl'
  | 'myAccountUrl'
  | 'oauthRedirectOrigin'
  | 'turnstileSiteKey';

function required(key: ConfigKey, source: string): string {
  const value = String(Constants.expoConfig?.extra?.[key] ?? '').trim().replace(/\/$/, '');
  if (!value) throw new Error(`${source} is not configured (Infisical)`);
  return value;
}

export const config = {
  apiBaseUrl: () => required('apiBaseUrl', 'EXPO_PUBLIC_API_BASE_URL'),
  authServiceUrl: () => required('authServiceUrl', 'FLEETCORES_AUTH_SERVICE_PUBLIC_URL'),
  myAccountUrl: () => required('myAccountUrl', 'MYACCOUNT_PUBLIC_URL'),
  oauthRedirectOrigin: () => required('oauthRedirectOrigin', 'NEXT_PUBLIC_FLEETCORES_CLIENT_PORTAL_URL'),
  turnstileSiteKey: () => required('turnstileSiteKey', 'FLEETCORES_TURNSTILE_SITE_KEY'),
};
