import { Link } from 'react-router-dom';
import { BadgeCheck, Building2, ShieldCheck, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest, type StoredSession } from '../lib/api';

export function HomePage({ session }: { session: StoredSession }) {
  const [me, setMe] = useState<any>(null);

  useEffect(() => {
    apiRequest('/api/v1/auth/me').then(setMe).catch(() => {});
  }, []);

  const acct = session.account;
  const isOrg = acct.account_type === 'organisation';
  const isMember = acct.account_type === 'member';
  const name = acct.display_name || acct.legal_name || acct.zolexora_id;

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center gap-5">
        <div className="h-16 w-16 rounded-2xl bg-[#0B1F3A] text-white font-bold text-2xl flex items-center justify-center shrink-0">
          {name.slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-slate-900">Welcome, {name}</h1>
          <p className="text-sm text-slate-500 mt-1">
            Zolexora ID: <span className="font-mono text-slate-700">{acct.zolexora_id}</span>
            {acct.email ? ` · ${acct.email}` : ''}
          </p>
          {isMember && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 inline-block mt-2">
              Scoped member under {session.org?.zolexora_org_id} · Restricted to {acct.product_scope || 'assigned product'}
            </p>
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Link
          to="/profile"
          className="bg-white rounded-2xl border border-slate-200 p-5 hover:border-[#0B1F3A] transition-colors space-y-2"
        >
          <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
            {isOrg ? <Building2 className="h-5 w-5" /> : <User className="h-5 w-5" />}
            {isOrg ? 'Business Profile' : 'Personal Info'}
          </div>
          <p className="text-sm text-slate-600">
            {isOrg
              ? 'Manage legal name, trade name, primary activity, logo, and official contact details.'
              : 'View and update your display name, email, phone number, and saved addresses.'}
          </p>
        </Link>

        {!isMember && (
          <Link
            to="/verification"
            className="bg-white rounded-2xl border border-slate-200 p-5 hover:border-[#0B1F3A] transition-colors space-y-2"
          >
            <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
              <BadgeCheck className="h-5 w-5" />
              Verification & Payouts
            </div>
            <p className="text-sm text-slate-600">
              Optional identity check, business PAN/GSTIN compliance, and settlement bank/UPI accounts.
            </p>
            {me?.verification && (
              <div className="text-xs text-slate-500 pt-1">
                Identity: <span className="font-medium">{me.verification.identity}</span> · PAN:{' '}
                <span className="font-medium">{me.verification.pan}</span> · Bank:{' '}
                <span className="font-medium">{me.verification.bank}</span>
              </div>
            )}
          </Link>
        )}

        <Link
          to="/security"
          className="bg-white rounded-2xl border border-slate-200 p-5 hover:border-[#0B1F3A] transition-colors space-y-2"
        >
          <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
            <ShieldCheck className="h-5 w-5" />
            Security & Active Sessions
          </div>
          <p className="text-sm text-slate-600">
            Configure Authenticator App (2FA), inspect signed-in devices, and review login history.
          </p>
        </Link>
      </div>
    </div>
  );
}
