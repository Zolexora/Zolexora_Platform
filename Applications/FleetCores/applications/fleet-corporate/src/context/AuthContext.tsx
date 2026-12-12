import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import {
  BusinessOption,
  BusinessSession,
  DriverProfile,
  MobileBootstrapResponse,
  MobilePersona,
  OrganisationSummary,
  TenantContext,
  UserMe,
  VendorProfile,
} from '../types/fleetcores';
import { storage } from '../lib/storage';
import { authApi } from '../lib/authApi';
import { ApiError, apiClient, setUnauthorizedHandler } from '../lib/api';
import { config } from '../lib/config';
import { resolvePersonas } from '../lib/personas';

const PERMISSION_REVALIDATE_MIN_AGE_MS = 5 * 1000;

interface AuthContextType {
  user: DriverProfile | null;
  driver: DriverProfile | null;
  vendor: VendorProfile | null;
  me: UserMe | null;
  organisation: OrganisationSummary | null;
  activeOrg: TenantContext | null;
  session: BusinessSession | null;
  bootstrap: MobileBootstrapResponse | null;
  permissions: string[];
  persona: MobilePersona;
  availableModes: MobilePersona[];
  activeMode: MobilePersona;
  setActiveMode: (mode: MobilePersona) => void;
  businesses: BusinessOption[];
  hasPersonalSession: boolean;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  startOAuth: (
    mode?: 'login' | 'signup',
    prompt?: 'login',
  ) => Promise<{ url: string; state: string; redirectUri: string }>;
  completeOAuth: (code: string, state?: string | null, redirectUri?: string) => Promise<void>;
  switchBusiness: () => Promise<void>;
  refreshContext: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function toDriverProfile(raw: MobileBootstrapResponse['driver']): DriverProfile | null {
  if (!raw) return null;
  return {
    id: raw.id,
    full_name: raw.full_name,
    name: raw.full_name,
    phone: raw.phone,
    email: raw.email ?? '',
    vendor_id: raw.vendor_id,
    driver_type: raw.driver_type,
    status: raw.status,
    license_number: raw.license_number,
    license_type: raw.license_type,
    license_expiry: raw.license_expiry,
  };
}

export function openMyAccountPortal(path = '/profile') {
  try {
    void Linking.openURL(`${config.myAccountUrl()}${path}`).catch(() => {});
  } catch {
    // ignore missing config when unconfigured
  }
}

/** Unified MyAccount OAuth2 + PKCE auth context for Organisation owners and scoped Fleetcores members. */
export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [bootstrap, setBootstrap] = useState<MobileBootstrapResponse | null>(null);
  const [session, setSession] = useState<BusinessSession | null>(null);
  const [activeModeState, setActiveModeState] = useState<MobilePersona | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const lastBootstrapAtRef = useRef(0);

  const clear = useCallback(async () => {
    await storage.clearSession();
    setBootstrap(null);
    setSession(null);
    setActiveModeState(null);
    lastBootstrapAtRef.current = 0;
  }, []);

  const loadContext = useCallback(async () => {
    const [boot, storedSession, savedMode] = await Promise.all([
      apiClient<MobileBootstrapResponse>('/api/v1/auth/mobile-bootstrap'),
      storage.getBusinessSession(),
      storage.getActiveMode(),
    ]);

    if (!boot.me.organisation_id || !boot.organisation) {
      await storage.setActiveOrgId(null);
      throw new Error('No active Fleetcores workspace is linked to this account yet. Create or join one on Zolexora MyAccount.');
    }

    await storage.setActiveOrgId(boot.me.organisation_id);
    lastBootstrapAtRef.current = Date.now();
    setBootstrap(boot);
    setSession(storedSession);
    setError(null);

    const resolved = resolvePersonas(boot);
    if (savedMode && resolved.available.includes(savedMode)) {
      setActiveModeState(savedMode);
    } else {
      setActiveModeState(resolved.primary);
    }
  }, []);

  useEffect(() => {
    storage.purgeLegacyLocalSessions();
    setUnauthorizedHandler(() => {
      void clear();
    });
    (async () => {
      try {
        const token = await storage.getToken();
        if (token) await loadContext();
      } catch (e: any) {
        setError(e?.message ?? null);
        await clear();
      } finally {
        setIsLoading(false);
      }
    })();
    return () => setUnauthorizedHandler(null);
  }, [clear, loadContext]);

  // Revalidate roles/permissions/workspace when app returns to foreground (native AppState or web focus).
  const isAuthenticated = !!bootstrap?.me?.organisation_id;
  useEffect(() => {
    if (!isAuthenticated) return;

    const revalidate = () => {
      if (Date.now() - lastBootstrapAtRef.current < PERMISSION_REVALIDATE_MIN_AGE_MS) {
        return;
      }
      lastBootstrapAtRef.current = Date.now();
      void loadContext().catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) {
          void clear();
        }
      });
    };

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') revalidate();
    });

    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onVisibility = () => {
        if (!document.hidden) revalidate();
      };
      window.addEventListener('focus', revalidate);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        appStateSub.remove();
        window.removeEventListener('focus', revalidate);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }

    return () => {
      appStateSub.remove();
    };
  }, [isAuthenticated, clear, loadContext]);

  const setActiveMode = useCallback((mode: MobilePersona) => {
    setActiveModeState(mode);
    storage.setActiveMode(mode).catch(() => {});
  }, []);

  const startOAuth = useCallback(async (mode: 'login' | 'signup' = 'login', prompt?: 'login') => {
    setError(null);
    return authApi.startMyAccountOAuth(mode, prompt);
  }, []);

  const completeOAuth = useCallback(
    async (code: string, state?: string | null, redirectUri?: string) => {
      setError(null);
      setIsLoading(true);
      try {
        await storage.setActiveOrgId(null);
        await authApi.completeOAuthSignIn(code, state, redirectUri);
        await loadContext();
      } catch (e: any) {
        await clear();
        setError(e?.message ?? 'Sign-in failed');
        throw e;
      } finally {
        setIsLoading(false);
      }
    },
    [clear, loadContext],
  );

  const logout = useCallback(async () => {
    await authApi.logout();
    setBootstrap(null);
    setSession(null);
    setActiveModeState(null);
    lastBootstrapAtRef.current = 0;
  }, []);

  const switchBusiness = useCallback(async () => {
    await logout();
  }, [logout]);

  const refreshContext = useCallback(async () => {
    await loadContext();
  }, [loadContext]);

  const driver = useMemo(() => toDriverProfile(bootstrap?.driver), [bootstrap]);
  const vendor = bootstrap?.vendor ?? null;
  const me = bootstrap?.me ?? null;
  const organisation = bootstrap?.organisation ?? null;
  const activeOrg = useMemo<TenantContext | null>(
    () => (organisation ? { organisation_id: organisation.id, organisation_name: organisation.name } : null),
    [organisation],
  );
  const permissions = bootstrap?.effective_permissions?.permissions ?? [];
  const { primary: persona, available: availableModes } = useMemo(() => resolvePersonas(bootstrap), [bootstrap]);
  const activeMode = activeModeState && availableModes.includes(activeModeState) ? activeModeState : persona;

  return (
    <AuthContext.Provider
      value={{
        user: driver,
        driver,
        vendor,
        me,
        organisation,
        activeOrg,
        session,
        bootstrap,
        permissions,
        persona,
        availableModes,
        activeMode,
        setActiveMode,
        businesses: [],
        hasPersonalSession: false,
        isAuthenticated,
        isLoading,
        error,
        startOAuth,
        completeOAuth,
        switchBusiness,
        refreshContext,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
