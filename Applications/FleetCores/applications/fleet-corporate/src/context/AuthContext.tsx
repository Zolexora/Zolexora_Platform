import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Linking } from 'react-native';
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
import { authApi, UnifiedLoginResult } from '../lib/authApi';
import { apiClient, setUnauthorizedHandler } from '../lib/api';
import { resolvePersonas } from '../lib/personas';

interface UnifiedLoginParams {
  identifier: string;
  password: string;
  turnstileToken?: string;
}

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
  login: (params: UnifiedLoginParams) => Promise<UnifiedLoginResult>;
  completeMfa: (mfaTicket: string, code: string) => Promise<void>;
  switchBusiness: (orgId: string, mfaCode?: string) => Promise<void>;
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
  void Linking.openURL(`https://myaccount.zolexora.com${path}`).catch(() => {});
}

/** Unified v2 Track 1 auth context for Organisation owners and scoped Fleetcores members. */
export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [bootstrap, setBootstrap] = useState<MobileBootstrapResponse | null>(null);
  const [session, setSession] = useState<BusinessSession | null>(null);
  const [activeModeState, setActiveModeState] = useState<MobilePersona | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const clear = useCallback(async () => {
    await storage.clearSession();
    setBootstrap(null);
    setSession(null);
    setActiveModeState(null);
  }, []);

  const loadContext = useCallback(async () => {
    const [boot, storedSession, savedMode] = await Promise.all([
      apiClient<MobileBootstrapResponse>('/api/v1/auth/mobile-bootstrap'),
      storage.getBusinessSession(),
      storage.getActiveMode(),
    ]);

    if (!boot.me.organisation_id || !boot.organisation) {
      throw new Error('No active Fleetcores workspace is linked to this account yet. Create or join one on myaccount.zolexora.com.');
    }

    setBootstrap(boot);
    setSession(storedSession);

    const resolved = resolvePersonas(boot);
    if (savedMode && resolved.available.includes(savedMode)) {
      setActiveModeState(savedMode);
    } else {
      setActiveModeState(resolved.primary);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clear();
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

  const setActiveMode = useCallback((mode: MobilePersona) => {
    setActiveModeState(mode);
    storage.setActiveMode(mode).catch(() => {});
  }, []);

  const login = async (params: UnifiedLoginParams): Promise<UnifiedLoginResult> => {
    setError(null);
    setIsLoading(true);
    try {
      const res = await authApi.unifiedLogin(params);
      if (res.status === 'signed_in') {
        if (res.mode !== 'business') {
          await clear();
          throw new Error('Zolexora Fleetcores Corporate requires a Business Account or scoped Fleetcores member account.');
        }
        await loadContext();
      }
      return res;
    } catch (e: any) {
      await clear();
      setError(e?.message ?? 'Sign-in failed');
      throw e;
    } finally {
      setIsLoading(false);
    }
  };

  const completeMfa = async (mfaTicket: string, code: string) => {
    setError(null);
    setIsLoading(true);
    try {
      const res = await authApi.verifyMfa(mfaTicket, code);
      if (res.status === 'signed_in') {
        if (res.mode !== 'business') {
          await clear();
          throw new Error('Zolexora Fleetcores Corporate requires a Business Account or scoped Fleetcores member account.');
        }
        await loadContext();
      }
    } catch (e: any) {
      setError(e?.message ?? 'Verification failed');
      throw e;
    } finally {
      setIsLoading(false);
    }
  };

  const switchBusiness = async () => {
    openMyAccountPortal('/profile');
  };

  const refreshContext = async () => {
    await loadContext();
  };

  const logout = async () => {
    await authApi.logout();
    setBootstrap(null);
    setSession(null);
    setActiveModeState(null);
  };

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
        isAuthenticated: !!bootstrap?.me?.organisation_id,
        isLoading,
        error,
        login,
        completeMfa,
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
