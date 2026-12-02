import { ExternalLink, ShieldCheck, UserCircle } from 'lucide-react';
import { useAuth } from '../../lib/auth-context';
import { MYACCOUNT_PUBLIC_URL } from '../../lib/runtime';

export default function Profile() {
  const { user, org, role } = useAuth();
  const accountUrl = MYACCOUNT_PUBLIC_URL();

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white tracking-tight flex items-center gap-2">
          <UserCircle className="w-6 h-6 text-indigo-400" />
          Zolexora Account
        </h1>
        <p className="text-xs text-slate-400 mt-0.5">
          Personal details, business profile, PAN/GST verification, and 2FA security are managed centrally at myaccount.zolexora.com.
        </p>
      </div>

      <div className="p-6 bg-[#12141f] border border-white/10 rounded-2xl space-y-6 shadow-xl">
        <div className="flex items-center gap-4 pb-6 border-b border-white/5">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center font-bold text-white text-xl shadow-lg">
            {(user?.name || 'U').charAt(0).toUpperCase()}
          </div>
          <div>
            <h2 className="text-base font-bold text-white">{user?.name || 'Authenticated User'}</h2>
            <div className="text-xs text-slate-400 font-mono">{user?.zolexora_id || user?.email || ''}</div>
            <div className="flex items-center gap-2 mt-1.5">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/20 capitalize">
                {role || 'member'}
              </span>
              {org?.zolexora_org_id && (
                <span className="text-[11px] text-slate-500 font-mono">Tenant: {org.zolexora_org_id}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-3">
          <a
            href={`${accountUrl}/profile`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-xs font-semibold text-white transition"
          >
            Manage Profile on Zolexora Account
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <a
            href={`${accountUrl}/security`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 px-4 py-2.5 text-xs font-medium text-slate-200 transition"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
            Security &amp; 2FA
          </a>
        </div>
      </div>
    </div>
  );
}
