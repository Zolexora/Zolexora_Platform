import { Link } from 'react-router-dom';
import { ArrowRight, BadgeCheck, Building2, ShieldCheck, User, Users } from 'lucide-react';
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
  const accountLabel = isOrg
    ? 'Business Workspace'
    : isMember
      ? `Scoped Member · ${acct.product_scope || 'app'}`
      : 'Personal Account';

  return (
    <div className="space-y-6">
      <section className="home-hero premium-card rounded-[1.75rem] border p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5 min-w-0">
          <div className="brand-mark h-16 w-16 rounded-2xl font-bold text-2xl flex items-center justify-center shrink-0">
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
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 shrink-0">
          <div className="rounded-xl border border-slate-200 bg-white/70 px-3.5 py-2.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Account Type</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-900">{accountLabel}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white/70 px-3.5 py-2.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Mobile</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-900">{acct.phone_number || me?.account?.phone_number || 'Verified'}</div>
          </div>
          {!isMember && (
            <div className="col-span-2 sm:col-span-1 rounded-xl border border-slate-200 bg-white/70 px-3.5 py-2.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Compliance</div>
              <div className="mt-0.5 text-sm font-semibold capitalize text-slate-900">
                {me?.verification?.pan || me?.verification?.identity || 'Optional'}
              </div>
            </div>
          )}
        </div>
      </section>

      <div
        className={`grid grid-cols-1 md:grid-cols-2 ${
          isOrg ? 'xl:grid-cols-4' : isMember ? 'xl:grid-cols-2' : 'xl:grid-cols-3'
        } gap-4`}
      >
        <Link
          to="/profile"
          className="premium-card bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-2">
            <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
              {isOrg ? <Building2 className="h-5 w-5" /> : <User className="h-5 w-5" />}
              {isOrg ? 'Business Profile' : 'Personal Info'}
            </div>
            <p className="text-sm text-slate-600">
              {isOrg
                ? 'Manage legal name, trade name, primary activity, logo, and official contact details.'
                : 'View and update your display name, email, phone number, and saved addresses.'}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B1F3A]">
            Open profile <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </Link>

        {!isMember && (
          <Link
            to="/verification"
            className="premium-card bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
                <BadgeCheck className="h-5 w-5" />
                Verification &amp; Payouts
              </div>
              <p className="text-sm text-slate-600">
                Optional identity check, business PAN/GSTIN compliance, and settlement bank/UPI accounts.
              </p>
              {me?.verification && (
                <div className="text-xs text-slate-500 pt-1">
                  Identity: <span className="font-medium capitalize">{me.verification.identity}</span> · PAN:{' '}
                  <span className="font-medium capitalize">{me.verification.pan}</span> · Bank:{' '}
                  <span className="font-medium capitalize">{me.verification.bank}</span>
                </div>
              )}
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B1F3A]">
              Manage verification <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>
        )}

        {isOrg && (
          <Link
            to="/members"
            className="premium-card bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
                <Users className="h-5 w-5" />
                Members &amp; Permissions
              </div>
              <p className="text-sm text-slate-600">
                Assign FleetCores roles, grant or block individual permissions, and manage member access.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B1F3A]">
              Manage team <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </Link>
        )}

        <Link
          to="/security"
          className="premium-card bg-white rounded-2xl border border-slate-200 p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-2">
            <div className="flex items-center gap-2.5 text-[#0B1F3A] font-semibold">
              <ShieldCheck className="h-5 w-5" />
              Security &amp; Active Sessions
            </div>
            <p className="text-sm text-slate-600">
              Configure Authenticator App (2FA), inspect signed-in devices, and review login history.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B1F3A]">
            Review security <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </Link>
      </div>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Account Identity Summary</h2>
            <span className="text-xs font-mono text-slate-500">{acct.zolexora_id}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div className="rounded-xl border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Display / Legal Name</div>
              <div className="font-medium text-slate-900 mt-0.5 truncate">{name}</div>
            </div>
            <div className="rounded-xl border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Primary Email</div>
              <div className="font-medium text-slate-900 mt-0.5 truncate">{acct.email || 'Not configured'}</div>
            </div>
          </div>
        </div>

        <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Workspace &amp; Security Posture</h2>
            <Link to="/security" className="text-xs font-semibold text-[#0B1F3A] hover:underline">
              Configure 2FA →
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div className="rounded-xl border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Two-Factor Security</div>
              <div className="font-medium text-slate-900 mt-0.5">
                {me?.account?.mfa_enabled || me?.mfa_enabled
                  ? 'Authenticator App Enabled'
                  : 'Protect with Authenticator App'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Workspace Scope</div>
              <div className="font-medium text-slate-900 mt-0.5 truncate">
                {session.org?.zolexora_org_id || acct.zolexora_id}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
