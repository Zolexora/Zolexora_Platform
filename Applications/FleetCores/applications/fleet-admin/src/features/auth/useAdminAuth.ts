import { useAuth } from '@zolexora/auth-client/react';

// This admin app uses the existing AuthGuard platform-admin product and an
// independently allowlisted callback origin, so no AuthGuard deployment is needed.
const PRODUCT = 'zolexora-admincore';

/** Fleet Admin uses AuthGuard's platform-admin OAuth flow through MyAccount. */
export function useAdminAuth() {
  const { user, loading, startAdminOAuthSignIn, completeAdminOAuthSignIn, signOut } = useAuth();

  return {
    user: user?.is_platform_admin ? user : null,
    isLoading: loading,
    startSignIn: () => {
      if (!startAdminOAuthSignIn) throw new Error('MyAccount administrator sign-in is unavailable.');
      return startAdminOAuthSignIn({
        product: PRODUCT,
        redirectUri: `${window.location.origin}/auth/callback`,
      });
    },
    completeSignIn: (code: string, state: string) => {
      if (!completeAdminOAuthSignIn) throw new Error('AuthGuard administrator sign-in is unavailable.');
      return completeAdminOAuthSignIn(code, state, `${window.location.origin}/auth/callback`);
    },
    signOut,
  };
}
