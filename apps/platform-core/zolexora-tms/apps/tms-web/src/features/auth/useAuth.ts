import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import {
  BUSINESS_SESSION_EXPIRED_EVENT,
  loadBusinessSession,
  openBusinessSession,
  signOutBusiness,
  type BusinessSession,
} from '@zolexora/auth-client/business-session';
import { apiClient } from '../../lib/api';
import { AUTH_SERVICE_PUBLIC_URL } from '../../lib/runtime';
import {
  clearBootstrapCache,
  getActiveOrgId,
  getSessionToken,
  loadBootstrapCache,
  purgeLegacyLocalSessions,
  saveBootstrapCache,
  setActiveOrgId,
} from '../../lib/session';
import type { AuthBootstrapResponse } from '../../types';

const BUSINESS_SESSION_CHANGED_EVENT = 'zolexora:tms-business-session-changed';
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const PERMISSION_REVALIDATE_MIN_AGE_MS = 60 * 1000;

function notifyBusinessSessionChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BUSINESS_SESSION_CHANGED_EVENT));
  }
}

/** Zolexora auth-service session (Track 1 personal + Track 2/business org-session) + TMS workspace context. */
export function useAuth() {
  const queryClient = useQueryClient();
  const {
    user: personalUser,
    loading: isPersonalLoading,
    getToken: getPersonalTokenFn,
    signOut: signOutPersonal,
  } = useZolexoraAuth();

  const [businessSession, setBusinessSession] = useState<BusinessSession | null>(() => loadBusinessSession());

  useEffect(() => {
    const sync = () => setBusinessSession(loadBusinessSession());
    const onExpired = () => {
      clearBootstrapCache();
      setBusinessSession(null);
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
    ? `biz:${businessSession.session_id}:${businessSession.org.zolexora_org_id}`
    : null;
  const sessionToken = hasBusinessSession ? getSessionToken() : null;
  const activeOrgStorage = getActiveOrgId();

  const cachedBootstrap = useMemo(
    () => (sessionToken ? loadBootstrapCache<AuthBootstrapResponse>(sessionToken, activeOrgStorage) : undefined),
    [sessionToken, activeOrgStorage],
  );

  const {
    data: bootstrap,
    isLoading: isBootstrapLoading,
    error: bootstrapError,
    dataUpdatedAt: bootstrapUpdatedAt,
  } = useQuery({
    queryKey: ['auth-bootstrap', activeSubjectKey, activeOrgStorage],
    queryFn: () => apiClient<AuthBootstrapResponse>('/api/v1/auth/bootstrap'),
    enabled: !!activeSubjectKey,
    initialData: cachedBootstrap,
    initialDataUpdatedAt: cachedBootstrap ? 0 : undefined,
  });

  const authMe = bootstrap?.me;
  const organisation = bootstrap?.organisation ?? undefined;
  const permissions = bootstrap?.effective_permissions ?? undefined;
  const runtime = bootstrap?.runtime ?? undefined;

  useEffect(() => {
    purgeLegacyLocalSessions();
  }, []);

  useEffect(() => {
    if (authMe?.organisation_id) {
      if (sessionToken && bootstrap) {
        saveBootstrapCache(sessionToken, authMe.organisation_id, bootstrap);
      }
      if (activeOrgStorage !== authMe.organisation_id) {
        queryClient.setQueryData(['auth-bootstrap', activeSubjectKey, authMe.organisation_id], bootstrap);
        setActiveOrgId(authMe.organisation_id);
      }
    } else if (hasBusinessSession && !isBootstrapLoading && !authMe) {
      clearBootstrapCache();
      setActiveOrgId(null);
    }
  }, [
    authMe?.organisation_id,
    isBootstrapLoading,
    authMe,
    bootstrap,
    sessionToken,
    activeOrgStorage,
    queryClient,
    activeSubjectKey,
    hasBusinessSession,
  ]);

  const enterBusiness = useCallback(
    async (zxOrgId: string, mfaCode?: string) => {
      const personalToken = await getPersonalTokenFn();
      if (!personalToken) throw new Error('Your Zolexora sign-in expired. Please sign in again.');
      await queryClient.cancelQueries();
      clearBootstrapCache();
      setActiveOrgId(null);
      await openBusinessSession(AUTH_SERVICE_PUBLIC_URL(), personalToken, {
        orgId: zxOrgId,
        product: 'zolexora-tms',
        mfaCode,
      });
      notifyBusinessSessionChanged();
      await queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] });
    },
    [getPersonalTokenFn, queryClient],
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

  // Revalidate permissions when tab regains focus so mid-session role edits take effect promptly.
  useEffect(() => {
    if (!hasBusinessSession) return;
    const onFocus = () => {
      if (Date.now() - (bootstrapUpdatedAt || 0) >= PERMISSION_REVALIDATE_MIN_AGE_MS) {
        void queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] });
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [hasBusinessSession, bootstrapUpdatedAt, queryClient]);

  // Idle auto-logout so forgotten open tabs do not keep active access indefinitely.
  const idleTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!hasBusinessSession && !personalUser) return;
    const resetTimer = () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => {
        toast.info('Signed out due to 30 minutes of inactivity.');
        void signOut();
      }, IDLE_TIMEOUT_MS);
    };
    resetTimer();
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    return () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [hasBusinessSession, personalUser, signOut]);

  const isCommander = authMe?.is_commander === true || permissions?.is_commander === true;

  const permissionSet = useMemo(
    () => new Set(permissions?.permissions ?? []),
    [permissions?.permissions],
  );

  const hasPermission = (module: string, page: string, action: string) => {
    if (isCommander) return true;
    if (!permissions) return false;
    return (
      permissionSet.has(`${module}.${page}.${action}`) ||
      permissionSet.has(`tms:${module}_${page}:${action}`)
    );
  };

  const hasAuthPermission = (perm: string) => {
    if (isCommander) return true;
    return permissionSet.has(perm);
  };

  const zolexoraOrgId =
    authMe?.zolexora_org_id ??
    organisation?.zolexora_org_id ??
    businessSession?.org.zolexora_org_id ??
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
  };
}
