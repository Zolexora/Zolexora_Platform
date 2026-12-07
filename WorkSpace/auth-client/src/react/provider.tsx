import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import { isValidZolexoraOrgId } from "@zolexora/utils/zolexora-id";
import {
  completeAdminOAuthSignIn as completeAdminOAuthExchange,
  completeOAuthSignIn as completeOAuthExchange,
  getMyAccountUrl,
  startAdminOAuthSignIn as launchAdminOAuth,
  startOAuthSignIn as launchOAuth,
} from "../oauth/index.js";
import {
  SESSION_STORAGE_KEY,
  SESSION_EXPIRED_EVENT,
  HEADER_AUTHORIZATION,
  HEADER_TURNSTILE_TOKEN,
} from "../constants.js";
import { resolveAuthUrl } from "../env.js";
import type {
  ZolexoraUser,
  ZolexoraOrganization,
  SignInParams,
  OrgSignInParams,
  AdminSignInParams,
  StoredSession,
} from "../types.js";
import { ZolexoraAuthContext, type ZolexoraAuthContextValue } from "./context.js";

export type AuthStorageMode = "local" | "session";

function safeGetStorage(mode: AuthStorageMode = "local"): Storage | null {
  try {
    if (typeof window !== "undefined") {
      return mode === "session" ? window.sessionStorage ?? null : window.localStorage ?? null;
    }
  } catch {}
  return null;
}

function clearLegacyLocalSession(mode: AuthStorageMode): void {
  if (mode !== "session") return;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {}
}

function loadSession(mode: AuthStorageMode = "local"): StoredSession | null {
  clearLegacyLocalSession(mode);
  const storage = safeGetStorage(mode);
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveSession(session: StoredSession | null, mode: AuthStorageMode = "local"): void {
  clearLegacyLocalSession(mode);
  const storage = safeGetStorage(mode);
  if (!storage) return;
  try {
    if (session) {
      storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      storage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {}
}

function isTokenExpired(jwtToken: string): boolean {
  try {
    const parts = jwtToken.split(".");
    if (parts.length !== 3) return false;
    const base64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(
      typeof atob !== "undefined"
        ? atob(base64)
        : Buffer.from(base64, "base64").toString("utf-8")
    );
    const now = Math.floor(Date.now() / 1000);
    return Boolean(payload.exp && now >= payload.exp);
  } catch {
    return false;
  }
}

function loadValidStoredSession(mode: AuthStorageMode = "local"): StoredSession | null {
  const stored = loadSession(mode);
  if (!stored || !stored.token) return null;
  if (isTokenExpired(stored.token)) {
    saveSession(null, mode);
    return null;
  }
  return stored;
}

export interface ZolexoraAuthProviderProps {
  children: ReactNode;
  authUrl?: string;
  myAccountUrl?: string;
  product?: string;
  /** Hydrate immediately from a non-expired stored session and revalidate in the background. */
  optimisticHydration?: boolean;
  /** 'local' persists across restarts; 'session' survives hard refresh and clears when the tab closes. */
  storageMode?: AuthStorageMode;
  initialSession?: {
    token?: string | null;
    user?: ZolexoraUser | null;
    org?: ZolexoraOrganization | null;
    role?: string | null;
  };
  firebaseAuth?: any;
  onAuthStateChange?: (
    user: ZolexoraUser | null,
    org: ZolexoraOrganization | null
  ) => void;
}

export function ZolexoraAuthProvider({
  children,
  authUrl,
  myAccountUrl,
  product = "zolexora-platform",
  optimisticHydration = false,
  storageMode = "local",
  initialSession,
  firebaseAuth,
  onAuthStateChange,
}: ZolexoraAuthProviderProps) {
  const baseUrl = useMemo(() => resolveAuthUrl(authUrl), [authUrl]);
  const centralAccountUrl = useMemo(
    () => (myAccountUrl?.trim() ? getMyAccountUrl(myAccountUrl) : undefined),
    [myAccountUrl]
  );
  const resolveCentralAccountUrl = useCallback(
    () => centralAccountUrl ?? getMyAccountUrl(),
    [centralAccountUrl]
  );

  const [bootSession] = useState<StoredSession | null>(() =>
    optimisticHydration && !initialSession?.user ? loadValidStoredSession(storageMode) : null
  );

  const [user, setUser] = useState<ZolexoraUser | null>(
    () => initialSession?.user ?? bootSession?.user ?? null
  );
  const [org, setOrg] = useState<ZolexoraOrganization | null>(
    () => initialSession?.org ?? bootSession?.org ?? null
  );
  const [role, setRole] = useState<string | null>(
    () => initialSession?.role ?? bootSession?.role ?? null
  );
  const [token, setToken] = useState<string | null>(
    () => initialSession?.token ?? bootSession?.token ?? null
  );
  const [firebaseUser, setFirebaseUser] = useState<any | null>(null);
  const [loading, setLoading] = useState<boolean>(
    () => !initialSession?.user && !bootSession?.user
  );
  const [error, setError] = useState<Error | null>(null);

  // Mount session hydration in browser
  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();

    async function hydrate() {
      const stored = loadValidStoredSession(storageMode);
      if (!stored) {
        if (isMounted) {
          if (bootSession) {
            setUser(null);
            setOrg(null);
            setRole(null);
            setToken(null);
          }
          setLoading(false);
        }
        return;
      }

      // Live session introspection with auth-service (non-blocking when optimisticHydration is enabled)
      try {
        const res = await fetch(`${baseUrl}/api/v1/auth/me`, {
          headers: { [HEADER_AUTHORIZATION]: `Bearer ${stored.token}` },
          signal: controller.signal,
        });

        if (res.ok) {
          if (isMounted) {
            setUser(stored.user);
            setOrg(stored.org);
            setRole(stored.role);
            setToken(stored.token);
            onAuthStateChange?.(stored.user, stored.org);
          }
        } else if (res.status === 401) {
          saveSession(null, storageMode);
          if (isMounted) {
            setUser(null);
            setOrg(null);
            setRole(null);
            setToken(null);
            onAuthStateChange?.(null, null);
          }
        }
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        // Network offline or auth-service unreachable: retain cached session gracefully
        if (isMounted) {
          setUser(stored.user);
          setOrg(stored.org);
          setRole(stored.role);
          setToken(stored.token);
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    hydrate();

    // Cross-tab / session expired listener
    const handleExpired = () => {
      saveSession(null, storageMode);
      if (isMounted) {
        setUser(null);
        setOrg(null);
        setRole(null);
        setToken(null);
        onAuthStateChange?.(null, null);
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener(SESSION_EXPIRED_EVENT, handleExpired);
    }

    // Firebase Auth listener if active
    let unsubscribeFirebase: (() => void) | undefined;
    if (firebaseAuth?.onAuthStateChanged) {
      unsubscribeFirebase = firebaseAuth.onAuthStateChanged((fbUser: any) => {
        if (isMounted) setFirebaseUser(fbUser);
      });
    }

    return () => {
      isMounted = false;
      controller.abort();
      if (typeof window !== "undefined") {
        window.removeEventListener(SESSION_EXPIRED_EVENT, handleExpired);
      }
      if (unsubscribeFirebase) unsubscribeFirebase();
    };
  }, [baseUrl, firebaseAuth, onAuthStateChange, bootSession, storageMode]);

  // Track 1 Unified Login
  /** Stores a Track 1 session returned by the auth service (password login, Google sign-in, or OAuth PKCE). */
  const applySession = useCallback(
    (data: { customToken?: string; access_token?: string; user?: any; account?: any; org?: any; claims?: any; routing?: { user_type?: string } }): ZolexoraUser => {
      const resolvedToken = data.access_token || data.customToken || "";
      const rawUser = data.account || data.user || {};
      const newUser: ZolexoraUser = {
        uid: rawUser.uid,
        account_type: rawUser.account_type ?? data.claims?.account_type,
        zolexora_id: rawUser.zolexora_id,
        email: rawUser.email ?? "",
        email_verified: rawUser.email_verified,
        phone_number: rawUser.phone_number ?? null,
        display_name: rawUser.display_name ?? null,
        legal_name: rawUser.legal_name ?? null,
        product_scope: rawUser.product_scope ?? data.claims?.product_scope ?? null,
      };
      const newOrg: ZolexoraOrganization | null = data.org
        ? {
            org_id: data.org.zolexora_org_id || data.org.org_id,
            zolexora_org_id: data.org.zolexora_org_id || data.org.org_id,
            name: data.org.name,
            role: data.claims?.org_role || data.claims?.role || data.org.role || "member",
            permissions: data.claims?.permissions || [],
          }
        : null;
      const resolvedRole =
        data.claims?.role ||
        (data.routing?.user_type === "consumer" ? "consumer" : "member");
      setUser(newUser);
      setOrg(newOrg);
      setRole(resolvedRole);
      setToken(resolvedToken);
      saveSession({ token: resolvedToken, user: newUser, org: newOrg, role: resolvedRole, savedAt: Date.now() }, storageMode);
      onAuthStateChange?.(newUser, newOrg);
      return newUser;
    },
    [onAuthStateChange, storageMode]
  );

  const signIn = useCallback(
    async (params: SignInParams) => {
      setError(null);
      setLoading(true);
      try {
        const res = await fetch(`${baseUrl}/api/v1/auth/public/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(params.turnstileToken
              ? { [HEADER_TURNSTILE_TOKEN]: params.turnstileToken }
              : {}),
            "X-Target-Product": params.product || product,
          },
          body: JSON.stringify({
            ...(/^\+?[\d\s\-()]{8,}$/.test(params.email_or_phone.trim())
              ? { phone_number: params.email_or_phone }
              : { email: params.email_or_phone }),
            password: params.password,
            product: params.product || product,
            turnstile_token: params.turnstileToken,
          }),
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.message || data.error?.message || "Sign in failed");
        }

        const newUser = applySession(data);
        return {
          user: newUser,
          customToken: data.customToken ?? data.access_token,
          routing: data.routing,
        };
      } catch (err: any) {
        setError(err);
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, product, firebaseAuth, applySession]
  );

  // Track 2 Org Employee Login
  const orgSignIn = useCallback(
    async (params: OrgSignInParams) => {
      setError(null);
      setLoading(true);
      try {
        // Canonical Zolexora handle validation
        const orgId = params.org_id.trim().toLowerCase();
        if (!isValidZolexoraOrgId(orgId)) {
          throw new Error(
            `Invalid Zolexora Org ID format: "${params.org_id}". Expected <userid>@zolexora.com`
          );
        }

        const res = await fetch(`${baseUrl}/api/v1/auth/employee/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(params.turnstileToken
              ? { [HEADER_TURNSTILE_TOKEN]: params.turnstileToken }
              : {}),
          },
          body: JSON.stringify({
            product: params.product || product,
            org_id: orgId,
            user_id_or_email: params.user_id_or_email,
            password: params.password,
            turnstile_token: params.turnstileToken,
          }),
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(
            data.message || data.error?.message || "Employee login failed"
          );
        }

        const newUser: ZolexoraUser = {
          uid: data.user.uid,
          zolexora_id: data.user.zolexora_id,
          email: data.user.email,
          status: data.user.status,
        };

        const newOrg: ZolexoraOrganization = {
          org_id: data.claims.org_id,
          zolexora_org_id: data.claims.org_id,
          name: data.org?.name || data.claims.org_id,
          role: data.claims.role,
          permissions: data.claims.permissions || [],
        };

        if (firebaseAuth?.signInWithCustomToken) {
          await firebaseAuth.signInWithCustomToken(data.customToken);
        }

        setUser(newUser);
        setOrg(newOrg);
        setRole(data.claims.role);
        setToken(data.customToken);

        saveSession({
          token: data.customToken,
          user: newUser,
          org: newOrg,
          role: data.claims.role,
          savedAt: Date.now(),
        }, storageMode);

        onAuthStateChange?.(newUser, newOrg);
        return { user: newUser, org: newOrg, customToken: data.customToken };
      } catch (err: any) {
        setError(err);
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, product, firebaseAuth, onAuthStateChange, storageMode]
  );

  // Track 3 Platform Admin Login
  const adminSignIn = useCallback(
    async (params: AdminSignInParams) => {
      setError(null);
      setLoading(true);
      try {
        const res = await fetch(`${baseUrl}/api/v1/auth/admin/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(params.turnstileToken
              ? { [HEADER_TURNSTILE_TOKEN]: params.turnstileToken }
              : {}),
          },
          body: JSON.stringify({
            username_or_email: params.email,
            password: params.password,
            turnstile_token: params.turnstileToken,
          }),
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(
            data.message || data.error?.message || "Platform Admin login failed"
          );
        }

        const newAdmin: ZolexoraUser = {
          uid: data.admin.id,
          zolexora_id: data.admin.zolexora_id,
          email: data.admin.email,
          is_platform_admin: true,
        };

        if (firebaseAuth?.signInWithCustomToken) {
          await firebaseAuth.signInWithCustomToken(data.customToken);
        }

        setUser(newAdmin);
        setOrg(null);
        setRole("superadmin");
        setToken(data.customToken);

        saveSession({
          token: data.customToken,
          user: newAdmin,
          org: null,
          role: "superadmin",
          savedAt: Date.now(),
        }, storageMode);

        onAuthStateChange?.(newAdmin, null);
        return { admin: data.admin, customToken: data.customToken };
      } catch (err: any) {
        setError(err);
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, firebaseAuth, onAuthStateChange, storageMode]
  );

  // Immediate Sign Out with Backend Revocation
  const signOut = useCallback(async () => {
    try {
      if (user?.uid && token) {
        // Trigger backend token revocation
        await fetch(`${baseUrl}/api/v1/auth/tokens/revoke`, {
          method: "POST",
          headers: { "Content-Type": "application/json", [HEADER_AUTHORIZATION]: `Bearer ${token}` },
          body: JSON.stringify({
            uid: user.uid,
            reason: "user_logout",
            revocation_type: "user_all_tokens",
          }),
        }).catch(() => {});
      }

      if (firebaseAuth?.signOut) {
        await firebaseAuth.signOut().catch(() => {});
      }
    } finally {
      saveSession(null, storageMode);
      setUser(null);
      setOrg(null);
      setRole(null);
      setToken(null);
      setError(null);
      setFirebaseUser(null);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
      }
      onAuthStateChange?.(null, null);
    }
  }, [baseUrl, user?.uid, token, firebaseAuth, onAuthStateChange, storageMode]);

  const getToken = useCallback(
    async (forceRefresh = false): Promise<string | null> => {
      if (firebaseAuth?.currentUser?.getIdToken) {
        return firebaseAuth.currentUser.getIdToken(forceRefresh);
      }
      return token;
    },
    [firebaseAuth, token]
  );

  const switchOrganization = useCallback(async (orgId: string) => {
    setOrg((prev) =>
      prev
        ? { ...prev, org_id: orgId, zolexora_org_id: orgId }
        : { org_id: orgId, role: "member", permissions: [] }
    );
  }, []);

  const clearError = useCallback(() => setError(null), []);

  const startOAuthSignIn = useCallback(
    (opts?: { product?: string; redirectUri?: string; returnTo?: string; mode?: "login" | "signup" }) =>
      launchOAuth({
        myAccountUrl: resolveCentralAccountUrl(),
        product: opts?.product || product,
        redirectUri: opts?.redirectUri,
        returnTo: opts?.returnTo,
        mode: opts?.mode,
      }),
    [product, resolveCentralAccountUrl]
  );

  const completeOAuthSignIn = useCallback(
    async (code: string, state?: string | null, redirectUri?: string) => {
      setError(null);
      setLoading(true);
      try {
        const res = await completeOAuthExchange({
          authUrl: baseUrl,
          code,
          state,
          redirectUri,
        });
        applySession(res);
        return res;
      } catch (err: any) {
        setError(err);
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, applySession]
  );

  const startAdminOAuthSignIn = useCallback(
    (opts?: { product?: string; redirectUri?: string }) =>
      launchAdminOAuth({
        myAccountUrl: resolveCentralAccountUrl(),
        product: opts?.product || product,
        redirectUri: opts?.redirectUri,
      }),
    [product, resolveCentralAccountUrl]
  );

  const completeAdminOAuthSignIn = useCallback(
    async (code: string, state?: string | null, redirectUri?: string) => {
      setError(null);
      setLoading(true);
      try {
        const res = await completeAdminOAuthExchange({
          authUrl: baseUrl,
          code,
          state,
          redirectUri,
        });
        if (!res?.customToken || res?.admin?.is_platform_admin !== true || !res?.admin?.id) {
          throw new Error("AuthGuard did not return a platform-administrator session.");
        }
        if (firebaseAuth?.signInWithCustomToken) {
          await firebaseAuth.signInWithCustomToken(res.customToken);
        }
        const newAdmin: ZolexoraUser = {
          uid: res.admin.id,
          zolexora_id: res.admin.zolexora_id,
          email: res.admin.email,
          is_platform_admin: true,
        };
        setUser(newAdmin);
        setOrg(null);
        setRole(res.admin.role || "superadmin");
        setToken(res.customToken);
        saveSession({
          token: res.customToken,
          user: newAdmin,
          org: null,
          role: res.admin.role || "superadmin",
          savedAt: Date.now(),
        }, storageMode);
        onAuthStateChange?.(newAdmin, null);
        return res;
      } catch (err: any) {
        setError(err);
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, firebaseAuth, onAuthStateChange, storageMode]
  );

  const value = useMemo<ZolexoraAuthContextValue>(
    () => ({
      user,
      org,
      role,
      loading,
      error,
      signIn,
      applySession,
      orgSignIn,
      adminSignIn,
      signOut,
      getToken,
      switchOrganization,
      clearError,
      myAccountUrl: centralAccountUrl,
      startOAuthSignIn,
      completeOAuthSignIn,
      startAdminOAuthSignIn,
      completeAdminOAuthSignIn,
      firebaseUser,
      isAuthenticated: !!user,
    }),
    [
      user,
      org,
      role,
      loading,
      error,
      signIn,
      applySession,
      orgSignIn,
      adminSignIn,
      signOut,
      getToken,
      switchOrganization,
      clearError,
      centralAccountUrl,
      startOAuthSignIn,
      completeOAuthSignIn,
      startAdminOAuthSignIn,
      completeAdminOAuthSignIn,
      firebaseUser,
    ]
  );

  return (
    <ZolexoraAuthContext.Provider value={value}>
      {children}
    </ZolexoraAuthContext.Provider>
  );
}
