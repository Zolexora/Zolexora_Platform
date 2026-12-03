import { ExternalLink, ShieldCheck, User } from 'lucide-react';
import { useAuth } from '../auth/useAuth';
import { MYACCOUNT_PUBLIC_URL } from '../../lib/runtime';

export function UserProfilePage() {
  const { user, authMe } = useAuth();
  const accountUrl = MYACCOUNT_PUBLIC_URL();

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Your Zolexora Account</h1>
        <p className="text-sm text-slate-400 mt-1">
          Personal info, security, authenticator MFA, and active sessions are managed centrally at myaccount.zolexora.com.
        </p>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 space-y-5">
        <div className="flex items-center gap-4">
          <div className="h-12 w-12 rounded-xl bg-cyan-950/80 border border-cyan-700/50 flex items-center justify-center text-cyan-300">
            <User className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-white">
              {authMe?.full_name || user?.email || 'Authenticated Account'}
            </h2>
            <p className="text-xs font-mono text-slate-400">
              {authMe?.zolexora_id || user?.zolexora_id || 'Signed in'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm border-t border-slate-800 pt-4">
          <div>
            <p className="text-xs text-slate-400">Email</p>
            <p className="text-slate-200 mt-0.5">{authMe?.email || user?.email || 'Not linked'}</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Phone</p>
            <p className="text-slate-200 mt-0.5">{authMe?.phone_number || user?.phone_number || 'Not linked'}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 pt-2">
          <a
            href={`${accountUrl}/profile`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-white transition"
          >
            Manage Profile on Zolexora Account
            <ExternalLink className="h-4 w-4" />
          </a>
          <a
            href={`${accountUrl}/security`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2.5 text-sm font-medium text-slate-200 transition"
          >
            <ShieldCheck className="h-4 w-4 text-cyan-400" />
            Security & 2FA
          </a>
        </div>
      </div>
    </div>
  );
}
