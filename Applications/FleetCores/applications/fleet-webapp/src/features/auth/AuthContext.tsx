import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import {
  BUSINESS_SESSION_EXPIRED_EVENT,
  loadBusinessSession,
  refreshBusinessSession,
  signOutBusiness,
  type BusinessSession,
} from '@zolexora/auth-client/business-session';
import { apiClient } from '../../lib/api';
import { AUTH_SERVICE_PUBLIC_URL } from '../../lib/runtime';
import { revokeOtherSessions } from '../../lib/authServiceApi';
import {
  clearBootstrapCache,
  getActiveOrgId,
  getSessionToken,
  loadBootstrapCacheEntry,
  purgeLegacyLocalSessions,
  saveBootstrapCache,
  setActiveOrgId,
} from '../../lib/session';
import type { AuthBootstrapResponse } from '../../types';

const BUSINESS_SESSION_CHANGED_EVENT = 'zolexora:fleetcores-business-session-changed';
const PERMISSION_REVALIDATE_MIN_AGE_MS = 5 * 1000;

function notifyBusinessSessionChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BUSINESS_SESSION_CHANGED_EVENT));
  }
}

function useAuthState() {
  const queryClient = useQueryClient();
  const {
    user: personalUser,
    loading: isPersonalLoading,
    signOut: signOutPersonal,
    startOAuthSignIn,
  } = useZolexoraAuth();

  const [businessSession, setBusinessSession] = useState<BusinessSession | null>(() => loadBusinessSession());
  const expiryToastAtRef = useRef(0);

  useEffect(() => {
    purgeLegacyLocalSessions();
    const sync = () => setBusinessSession(loadBusinessSession());
    const onExpired = () => {
      clearBootstrapCache();
      setActiveOrgId(null);
      setBusinessSession(null);
      const now = Date.now();
      if (now - expiryToastAtRef.current > 5000) {
        expiryToastAtRef.current = now;
        toast.info('Session ended: signed in elsewhere or expired.');
      }
    };
    window.addEventListener(BUSINESS_SESSION_CHANGED_EVENT, sync);
    window.addEventListener(BUSINESS_SESSION_EXPIRED_EVENT, onExpired);
    return () => {
      window.removeEventListener(BUSINESS_SESSION_CHANGED_EVENT, sync);
      window.removeEventListener(BUSINESS_SESSION_EXPIRED_EVENT, onExpired);
    };
  }, []);

  const hasBusinessSession = !!businessSession;
  const activeSubjectKey = businessSession
    ? `biz:${businessSession.session_id}:${businessSession.org?.zolexora_org_id ?? businessSession.account?.zolexora_id ?? 'account'}`
    : null;
  const sessionToken = hasBusinessSession ? getSessionToken() : null;
  const activeOrgStorage = getActiveOrgId();

  const cachedEntry = useMemo(
    () => (sessionToken ? loadBootstrapCacheEntry<AuthBootstrapResponse>(sessionToken, activeOrgStorage) : undefined),
    [sessionToken, activeOrgStorage],
  );

  const {
    data: bootstrap,
    isLoading: isBootstrapLoading,
    error: bootstrapError,
    dataUpdatedAt: bootstrapUpdatedAt,
  } = useQuery({
    queryKey: ['auth-bootstrap', activeSubjectKey],
    queryFn: () => apiClient<AuthBootstrapResponse>('/api/v1/auth/bootstrap'),
    enabled: !!activeSubjectKey,
    initialData: cachedEntry?.data,
    initialDataUpdatedAt: cachedEntry ? (cachedEntry.savedAt ?? 0) : undefined,
  });

  const authMe = bootstrap?.me;
  const organisation = bootstrap?.organisation ?? undefined;
  const permissions = bootstrap?.effective_permissions ?? undefined;
  const runtime = bootstrap?.runtime ?? undefined;

  useEffect(() => {
    if (authMe?.organisation_id) {
      if (sessionToken && bootstrap) {
        saveBootstrapCache(sessionToken, authMe.organisation_id, bootstrap);
      }
      if (activeOrgStorage !== authMe.organisation_id) {
        setActiveOrgId(authMe.organisation_id);
      }
    } else if (hasBusinessSession && !isBootstrapLoading && !authMe) {
      clearBootstrapCache();
      setActiveOrgId(null);
    }
  }, [authMe?.organisation_id, isBootstrapLoading, authMe, bootstrap, sessionToken, activeOrgStorage, hasBusinessSession]);

  const enterBusiness = useCallback(
    async (_zxOrgId: string, _mfaCode?: string) => {
      await startOAuthSignIn?.({ product: 'fleetcores', returnTo: window.location.origin });
    },
    [startOAuthSignIn],
  );

  const adoptBusinessSession = useCallback(async () => {
    await queryClient.cancelQueries();
    clearBootstrapCache();
    setActiveOrgId(null);
    notifyBusinessSessionChanged();
    await queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] });
  }, [queryClient]);

  const switchBusiness = useCallback(async () => {
    await queryClient.cancelQueries();
    clearBootstrapCache();
    setActiveOrgId(null);
    await signOutBusiness(AUTH_SERVICE_PUBLIC_URL());
    notifyBusinessSessionChanged();
    queryClient.clear();
  }, [queryClient]);

  const signOut = useCallback(async () => {
    await queryClient.cancelQueries();
    clearBootstrapCache();
    setActiveOrgId(null);
    await signOutBusiness(AUTH_SERVICE_PUBLIC_URL());
    notifyBusinessSessionChanged();
    await signOutPersonal();
    queryClient.clear();
  }, [signOutPersonal, queryClient]);

  const signOutAll = useCallback(async () => {
    await queryClient.cancelQueries();
    clearBootstrapCache();
    setActiveOrgId(null);
    // Revoke every other active business session before ending this one.
    await revokeOtherSessions().catch(() => {});
    await signOutBusiness(AUTH_SERVICE_PUBLIC_URL());
    notifyBusinessSessionChanged();
    await signOutPersonal();
    queryClient.clear();
  }, [signOutPersonal, queryClient]);

  // Revalidate active session on focus / tab return so superseded logins log out cleanly
  useEffect(() => {
    if (!hasBusinessSession) return;
    const revalidate = () => {
      if (document.hidden) return;
      if (Date.now() - (bootstrapUpdatedAt || 0) >= PERMISSION_REVALIDATE_MIN_AGE_MS) {
        void queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] });
      }
    };
    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [hasBusinessSession, bootstrapUpdatedAt, queryClient]);

  // Keep the business session alive while this browser tab remains open.
  useEffect(() => {
    if (!hasBusinessSession) return;
    let refreshTimer: number | null = null;
    let disposed = false;

    const scheduleRefresh = () => {
      if (disposed) return;
      const session = loadBusinessSession();
      if (!session) return;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      const refreshIn = Math.max(30_000, session.expires_at - Date.now() - 60_000);
      refreshTimer = window.setTimeout(async () => {
        try {
          await refreshBusinessSession(AUTH_SERVICE_PUBLIC_URL());
          scheduleRefresh();
        } catch {
          // Network outages should not sign out the user; retry in a minute.
          refreshTimer = window.setTimeout(scheduleRefresh, 60_000);
        }
      }, refreshIn);
    };

    scheduleRefresh();
    return () => {
      disposed = true;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [hasBusinessSession]);

  const isCommander = authMe?.is_commander === true || permissions?.is_commander === true;
  const permissionSet = useMemo(() => new Set(permissions?.permissions ?? []), [permissions?.permissions]);

  const hasPermission = useCallback(
    (module: string, page: string, action: string) => {
      if (isCommander) return true;
      if (!permissions) return false;
      return (
        permissionSet.has(`${module}.${page}.${action}`) ||
        permissionSet.has(`fleetcores:${module}_${page}:${action}`)
      );
    },
    [isCommander, permissions, permissionSet],
  );

  const hasAuthPermission = useCallback(
    (perm: string) => (isCommander ? true : permissionSet.has(perm)),
    [isCommander, permissionSet],
  );

  const zolexoraOrgId =
    authMe?.zolexora_org_id ??
    organisation?.zolexora_org_id ??
    businessSession?.org?.zolexora_org_id ??
    null;

  const activeUser = useMemo(() => {
    if (authMe) {
      return {
        uid: authMe.user_id,
        zolexora_id: authMe.zolexora_id ?? personalUser?.zolexora_id ?? '',
        email: authMe.email ?? personalUser?.email ?? undefined,
        full_name: authMe.full_name ?? undefined,
        phone_number: authMe.phone_number ?? undefined,
      };
    }
    if (businessSession) {
      return {
        uid: businessSession.session_id,
        zolexora_id: '',
        email: undefined,
      };
    }
    return null;
  }, [authMe, businessSession, personalUser]);

  return {
    user: activeUser,
    personalUser,
    personalSignedIn: !!personalUser,
    businessSession,
    zolexoraOrgId,
    authMe,
    organisation,
    permissions,
    runtime,
    isLoading:
      (!hasBusinessSession && isPersonalLoading) ||
      (hasBusinessSession && isBootstrapLoading),
    error: bootstrapError,
    isCommander,
    hasPermission,
    hasAuthPermission,
    enterBusiness,
    adoptBusinessSession,
    switchBusiness,
    signOut,
    signOutAll,
  };
}

export type FleetCoresAuthContextValue = ReturnType<typeof useAuthState>;

const AuthContext = createContext<FleetCoresAuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const value = useAuthState();
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useFleetCoresAuth(): FleetCoresAuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
