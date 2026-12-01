import React from 'react';
import { Link } from 'react-router-dom';
import { Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from '../features/auth/useAuth';

export type AuthCheckContext = ReturnType<typeof useAuth>;

interface PermissionRouteProps {
  allow: (auth: AuthCheckContext) => boolean;
  title?: string;
  children: React.ReactNode;
}

export function PermissionRoute({ allow, title = 'Access Restricted', children }: PermissionRouteProps) {
  const auth = useAuth();

  if (auth.isLoading) {
    return (
      <div className="flex min-h-[240px] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
      </div>
    );
  }

  if (!allow(auth)) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-rose-800/40 bg-slate-900/70 p-8 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/10 text-rose-400">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-semibold text-white">{title}</h2>
        <p className="mt-2 text-sm text-slate-400">
          Your role does not have permission to view this section. Contact your organisation Commander if you need access.
        </p>
        <div className="mt-5 flex justify-center gap-3">
          <Link
            to="/dashboard"
            className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-white hover:bg-slate-700 transition"
          >
            Back to Dashboard
          </Link>
          <Link
            to="/userprofile"
            className="rounded-lg border border-cyan-700/40 bg-cyan-900/20 px-4 py-2 text-xs font-medium text-cyan-300 hover:bg-cyan-900/40 transition"
          >
            User Profile
          </Link>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
