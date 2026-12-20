'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  SESSION_EXPIRED_EVENT,
  SESSION_STORAGE_KEY,
  completeAdminOAuthSignIn as completeAdminOAuthExchange,
  startAdminOAuthSignIn as launchAdminOAuth,
} from '@zolexora/auth-client';
import AppShell from './AppShell';

export interface AdminUser {
  uid: string;
  zolexora_id?: string | null;
  email?: string | null;
  role?: string | null;
  is_platform_admin: true;
}

interface AdminAuthContextValue {
  user: AdminUser | null;
  loading: boolean;
  startAdminOAuthSignIn: () => Promise<string>;
  completeAdminOAuthSignIn: (code: string, state: string, redirectUri: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AdminAuthContext = createContext<AdminAuthContextValue | null>(null);

export function useAdminAuth(): AdminAuthContextValue {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) throw new Error('useAdminAuth must be used inside AuthGate');
  return ctx;
}

interface AuthGateProps {
  authUrl: string;
  myAccountUrl: string;
  children: React.ReactNode;
}

function clearLegacyStoredTokens() {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }
}

/** Routes unauthenticated visits through MyAccount's isolated platform-admin login.
 *  Session tokens are stored exclusively in an HttpOnly cookie set by FastAPI (/api/session). */
export default function AuthGate({ authUrl, myAccountUrl, children }: AuthGateProps) {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);

  const startAdminOAuthSignIn = useCallback(
    () => launchAdminOAuth({ myAccountUrl, product: 'zolexora-admincore' }),
    [myAccountUrl],
  );

  const completeAdminOAuthSignIn = useCallback(
    async (code: string, state: string, redirectUri: string) => {
      const session = await completeAdminOAuthExchange<{ customToken?: string }>({
        authUrl,
        code,
        state,
        redirectUri,
      });
      if (!session?.customToken) {
        throw new Error('AuthGuard did not return an administrator session.');
      }
      const response = await fetch('/api/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: session.customToken }),
        cache: 'no-store',
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.user?.is_platform_admin !== true) {
        throw new Error(result?.detail || result?.error || 'Could not establish the protected Admincore session.');
      }
      clearLegacyStoredTokens();
      setUser(result.user as AdminUser);
    },
    [authUrl],
  );

  const signOut = useCallback(async () => {
    await fetch('/api/session', {
      method: 'DELETE',
      credentials: 'same-origin',
      cache: 'no-store',
    }).catch(() => {});
    clearLegacyStoredTokens();
    setUser(null);
    await startAdminOAuthSignIn().catch(() => {});
  }, [startAdminOAuthSignIn]);

  useEffect(() => {
    if (!authUrl || !myAccountUrl) {
      setLoading(false);
      return;
    }
    clearLegacyStoredTokens();
    let active = true;
    fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        return data?.user?.is_platform_admin === true ? (data.user as AdminUser) : null;
      })
      .catch(() => null)
      .then((nextUser) => {
        if (active) {
          setUser(nextUser);
          setLoading(false);
        }
      });

    const onExpired = () => {
      setUser(null);
      setLoading(false);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => {
      active = false;
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
    };
  }, [authUrl, myAccountUrl]);

  if (!authUrl || !myAccountUrl) {
    return (
      <Centered>
        <p role="alert" className="text-sm text-[var(--danger)]">
          Sign-in is not configured: set AUTH_SERVICE_PUBLIC_URL and MYACCOUNT_PUBLIC_URL in Infisical for Admincore.
        </p>
      </Centered>
    );
  }

  return (
    <AdminAuthContext.Provider value={{ user, loading, startAdminOAuthSignIn, completeAdminOAuthSignIn, signOut }}>
      <Gate>{children}</Gate>
    </AdminAuthContext.Provider>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, loading, startAdminOAuthSignIn } = useAdminAuth();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const isCallback = pathname === '/auth/callback';
  const isSignInStart = pathname === '/auth/start';

  useEffect(() => {
    if (isCallback) return;
    if (isSignInStart) {
      if (started.current) return;
      started.current = true;
      startAdminOAuthSignIn().catch((cause: any) => {
        started.current = false;
        setError(cause?.message || 'Unable to open administrator sign-in.');
      });
      return;
    }
    if (loading || user?.is_platform_admin || started.current) return;
    started.current = true;
    startAdminOAuthSignIn().catch((cause: any) => {
      started.current = false;
      setError(cause?.message || 'Unable to open MyAccount sign-in.');
    });
  }, [isCallback, isSignInStart, loading, startAdminOAuthSignIn, user?.is_platform_admin]);

  if (isCallback) return <>{children}</>;
  if (isSignInStart) {
    return (
      <Centered>
        <p className="text-sm text-[var(--muted)]">
          Redirecting to secure MyAccount administrator sign-in…
          {error && <span role="alert" className="block mt-3 text-[var(--danger)]">{error}</span>}
        </p>
      </Centered>
    );
  }
  if (loading) return <Centered><p className="text-sm text-[var(--muted)]">Checking administrator session…</p></Centered>;
  if (user?.is_platform_admin) return <AppShell>{children}</AppShell>;

  return (
    <Centered>
      <div className="max-w-md text-center">
        <p className="text-sm text-[var(--muted)]">Redirecting to secure MyAccount administrator sign-in…</p>
        {error && <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p>}
        {error && (
          <button
            type="button"
            className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-ink)] hover:opacity-90"
            onClick={() => {
              setError(null);
              started.current = false;
              void startAdminOAuthSignIn().catch((cause: any) => {
                started.current = false;
                setError(cause?.message || 'Unable to open MyAccount sign-in.');
              });
            }}
          >
            Try again
          </button>
        )}
      </div>
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center px-4">{children}</div>;
}
