import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { BusinessSession, MobilePersona } from '../types/fleetcores';

const BUSINESS_SESSION_KEY = 'zolexora_fleetcores_business_session';
const ACTIVE_ORG_ID_KEY = 'zolexora_fleetcores_active_org_id';
const PERSONAL_TOKEN_KEY = 'zolexora_fleetcores_personal_token';
const ACTIVE_MODE_KEY = 'zolexora_fleetcores_active_mode';
const LEGACY_TOKEN_KEY = 'zolexora_fleetcores_session_token';
const TRACKING_TRIP_KEY = 'zolexora_fleetcores_tracking_trip_id';
const TRACKING_QUEUE_KEY = 'zolexora_fleetcores_gps_queue';

const WEB_SESSION_AUTH_KEYS = new Set([
  BUSINESS_SESSION_KEY,
  ACTIVE_ORG_ID_KEY,
  PERSONAL_TOKEN_KEY,
  ACTIVE_MODE_KEY,
  LEGACY_TOKEN_KEY,
]);

export interface QueuedGpsPing {
  tripId: string;
  latitude: number;
  longitude: number;
  timestamp: string;
}

function getWebStorage(key: string): Storage | null {
  if (typeof window === 'undefined') return null;
  return WEB_SESSION_AUTH_KEYS.has(key) ? window.sessionStorage : window.localStorage;
}

export function purgeLegacyLocalSessions(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    WEB_SESSION_AUTH_KEYS.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // ignore
  }
}

async function getItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    purgeLegacyLocalSessions();
    try {
      return getWebStorage(key)?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(key);
}

async function setItem(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      getWebStorage(key)?.setItem(key, value);
    } catch {
      // ignore storage quota errors
    }
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function deleteItem(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      getWebStorage(key)?.removeItem(key);
    } catch {
      // ignore
    }
    return;
  }
  await SecureStore.deleteItemAsync(key).catch(() => {});
}

export const storage = {
  async getBusinessSession(): Promise<BusinessSession | null> {
    const raw = await getItem(BUSINESS_SESSION_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as BusinessSession;
    } catch {
      return null;
    }
  },

  async setBusinessSession(session: BusinessSession): Promise<void> {
    await setItem(BUSINESS_SESSION_KEY, JSON.stringify(session));
  },

  async getToken(): Promise<string | null> {
    const session = await this.getBusinessSession();
    if (session?.access_token) return session.access_token;
    return getItem(LEGACY_TOKEN_KEY);
  },

  getPersonalToken(): Promise<string | null> {
    return getItem(PERSONAL_TOKEN_KEY);
  },

  setPersonalToken(token: string): Promise<void> {
    return setItem(PERSONAL_TOKEN_KEY, token);
  },

  getActiveOrgId(): Promise<string | null> {
    return getItem(ACTIVE_ORG_ID_KEY);
  },

  setActiveOrgId(orgId: string | null): Promise<void> {
    return orgId ? setItem(ACTIVE_ORG_ID_KEY, orgId) : deleteItem(ACTIVE_ORG_ID_KEY);
  },

  async getActiveMode(): Promise<MobilePersona | null> {
    return (await getItem(ACTIVE_MODE_KEY)) as MobilePersona | null;
  },

  setActiveMode(mode: MobilePersona): Promise<void> {
    return setItem(ACTIVE_MODE_KEY, mode);
  },

  getActiveTrackingTripId(): Promise<string | null> {
    return getItem(TRACKING_TRIP_KEY);
  },

  setActiveTrackingTripId(tripId: string | null): Promise<void> {
    return tripId ? setItem(TRACKING_TRIP_KEY, tripId) : deleteItem(TRACKING_TRIP_KEY);
  },

  async getQueuedGpsPings(): Promise<QueuedGpsPing[]> {
    const raw = await getItem(TRACKING_QUEUE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },

  async setQueuedGpsPings(pings: QueuedGpsPing[]): Promise<void> {
    if (pings.length === 0) {
      await deleteItem(TRACKING_QUEUE_KEY);
      return;
    }
    await setItem(TRACKING_QUEUE_KEY, JSON.stringify(pings.slice(-20)));
  },

  async clearSession(): Promise<void> {
    await Promise.all([
      deleteItem(BUSINESS_SESSION_KEY),
      deleteItem(ACTIVE_ORG_ID_KEY),
      deleteItem(PERSONAL_TOKEN_KEY),
      deleteItem(ACTIVE_MODE_KEY),
      deleteItem(LEGACY_TOKEN_KEY),
      deleteItem(TRACKING_TRIP_KEY),
      deleteItem(TRACKING_QUEUE_KEY),
    ]);
  },
};
