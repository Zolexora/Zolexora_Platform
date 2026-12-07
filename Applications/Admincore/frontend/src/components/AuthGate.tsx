'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ZolexoraAuthProvider, useAuth } from '@zolexora/auth-client/react';
import AppShell from './AppShell';

interface AuthGateProps {
  authUrl: string;
  myAccountUrl: string;
  children: React.ReactNode;
}

/** Routes unauthenticated visits through MyAccount's isolated platform-admin login. */
export default function AuthGate({ authUrl, myAccountUrl, children }: AuthGateProps) {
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
    <ZolexoraAuthProvider
      authUrl={authUrl}
      myAccountUrl={myAccountUrl}
      product="zolexora-admincore"
      storageMode="session"
    >
      <Gate>{children}</Gate>
    </ZolexoraAuthProvider>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, loading, startAdminOAuthSignIn } = useAuth();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const isCallback = pathname === '/auth/callback';

  useEffect(() => {
    if (loading || user?.is_platform_admin || isCallback || started.current) return;
    if (!startAdminOAuthSignIn) {
      setError('MyAccount sign-in is unavailable. Stop and restart `pnpm run start:admincore`, then refresh this page.');
      return;
    }
    started.current = true;
    startAdminOAuthSignIn({ product: 'zolexora-admincore' }).catch((cause: any) => {
      started.current = false;
      setError(cause?.message || 'Unable to open MyAccount sign-in.');
    });
  }, [isCallback, loading, startAdminOAuthSignIn, user?.is_platform_admin]);

  if (isCallback) return <>{children}</>;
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
              if (!startAdminOAuthSignIn) {
                setError('MyAccount sign-in is unavailable. Stop and restart `pnpm run start:admincore`, then refresh this page.');
                return;
              }
              void startAdminOAuthSignIn({ product: 'zolexora-admincore' }).catch((cause: any) => {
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
