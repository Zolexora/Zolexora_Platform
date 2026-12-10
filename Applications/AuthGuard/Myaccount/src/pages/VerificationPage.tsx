import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { BadgeCheck, Landmark, Loader2 } from 'lucide-react';
import { apiRequest, type StoredSession } from '../lib/api';

export function VerificationPage({ session }: { session: StoredSession }) {
  const isOrg = session.account.account_type === 'organisation';
  const orgId = session.org?.zolexora_org_id || session.account.zolexora_id;

  const [loading, setLoading] = useState(true);
  const [orgData, setOrgData] = useState<any>(null);
  const [summary, setSummary] = useState<any>(null);
  const [payouts, setPayouts] = useState<any[]>([]);

  // Optional compliance PAN form
  const [pan, setPan] = useState('');
  const [hasReg, setHasReg] = useState<boolean | undefined>(undefined);
  const [hasLlpin, setHasLlpin] = useState<boolean | undefined>(undefined);
  const [gstin, setGstin] = useState('');

  // Bank/UPI form
  const [payoutKind, setPayoutKind] = useState<'bank' | 'upi'>('bank');
  const [holderName, setHolderName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [vpa, setVpa] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      if (isOrg) {
        const [o, v, pa] = await Promise.all([
          apiRequest<{ organization: any }>(`/api/v1/organizations/${encodeURIComponent(orgId)}`),
          apiRequest<any>(`/api/v1/organizations/${encodeURIComponent(orgId)}/verification`),
          apiRequest<{ accounts: any[] }>(`/api/v1/organizations/${encodeURIComponent(orgId)}/payout-accounts`),
        ]);
        setOrgData(o.organization);
        setHolderName(o.organization.legal_name || '');
        setSummary(v);
        setPayouts(pa.accounts || []);
      } else {
        const me = await apiRequest<any>('/api/v1/auth/me');
        setSummary(me.verification);
      }
    } catch (e: any) {
      toast.error(e?.message || 'Unable to load verification details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleLinkPan = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(orgId)}/compliance-pan`, {
        method: 'PUT',
        body: {
          pan: pan.trim(),
          ...(hasReg !== undefined ? { has_business_registration: hasReg } : {}),
          ...(hasLlpin !== undefined ? { has_llpin: hasLlpin } : {}),
        },
      });
      toast.success('PAN linked to your business');
      setPan('');
      await loadAll();
    } catch (e: any) {
      toast.error(e?.message || 'Could not link PAN');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyGst = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(orgId)}/verification/gst`, {
        method: 'POST',
        body: { gstin: gstin.trim() },
      });
      toast.success('GSTIN verification submitted');
      setGstin('');
      await loadAll();
    } catch (e: any) {
      toast.error(e?.message || 'GST verification failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAddPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(orgId)}/payout-accounts`, {
        method: 'POST',
        body:
          payoutKind === 'bank'
            ? { kind: 'bank', holder_name: holderName.trim(), account_number: accountNumber.trim(), ifsc: ifsc.trim() }
            : { kind: 'upi', holder_name: holderName.trim(), vpa: vpa.trim() },
      });
      toast.success('Payout account added');
      setAccountNumber('');
      setIfsc('');
      setVpa('');
      await loadAll();
    } catch (e: any) {
      toast.error(e?.message || 'Could not add payout account');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="premium-card bg-white rounded-2xl border border-slate-200 p-8 flex items-center justify-center text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading verification...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <BadgeCheck className="h-5 w-5 text-[#0B1F3A]" />
          <h1 className="text-xl font-semibold text-slate-900">Verification & Compliance</h1>
        </div>
        <p className="text-sm text-slate-500">
          Verification is optional after signup and required only when enabling payouts, invoicing, or verified badges.
        </p>

        {isOrg && (
          <div className="pt-2 space-y-4">
            {summary?.checks && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {summary.checks.map((c: any) => (
                  <div key={c.check} className="p-3.5 rounded-xl border border-slate-200 flex items-center justify-between">
                    <span className="text-sm font-medium capitalize text-slate-800">{c.check}</span>
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 capitalize">
                      {c.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
              {orgData?.pan_last4 ? (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                  PAN on file: <span className="font-mono font-semibold">XXXXXX{orgData.pan_last4}</span> · Business kind:{' '}
                  <span className="font-medium capitalize">{orgData.business_kind || 'unspecified'}</span>
                </div>
              ) : (
                <form onSubmit={handleLinkPan} className="p-4 rounded-xl border border-slate-200 space-y-3">
                  <div className="text-sm font-medium text-slate-900">Link Business PAN (Optional)</div>
                  <input
                    type="text"
                    value={pan}
                    onChange={(e) => setPan(e.target.value.toUpperCase())}
                    placeholder="AABCZ1234F"
                    maxLength={10}
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm font-mono uppercase"
                  />
                  {pan[3] === 'P' && (
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={hasReg === true}
                        onChange={(e) => setHasReg(e.target.checked)}
                      />
                      Sole proprietorship with Udyam/Shop Act/GST registration
                    </label>
                  )}
                  {pan[3] === 'F' && (
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={hasLlpin === true}
                        onChange={(e) => setHasLlpin(e.target.checked)}
                      />
                      Registered LLP (has LLPIN)
                    </label>
                  )}
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 h-9 rounded-lg bg-[#0B1F3A] text-white text-sm font-medium cursor-pointer"
                  >
                    Save PAN
                  </button>
                </form>
              )}

              <form onSubmit={handleVerifyGst} className="p-4 rounded-xl border border-slate-200 space-y-3">
                <div className="text-sm font-medium text-slate-900">Verify GSTIN</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={gstin}
                    onChange={(e) => setGstin(e.target.value.toUpperCase())}
                    placeholder="27AABCZ1234F1Z5"
                    maxLength={15}
                    className="flex-1 h-10 px-3 rounded-xl border border-slate-300 text-sm font-mono uppercase"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 h-10 rounded-xl bg-[#0B1F3A] text-white text-sm font-medium cursor-pointer"
                  >
                    Verify GST
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {!isOrg && summary && (
          <div className="p-4 rounded-xl border border-slate-200 text-sm text-slate-700">
            Identity verification status: <span className="font-semibold capitalize">{summary.identity || 'not_submitted'}</span>
          </div>
        )}
      </div>

      {isOrg && (
        <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Landmark className="h-5 w-5 text-[#0B1F3A]" />
            <h2 className="text-lg font-semibold text-slate-900">Settlement Payout Accounts</h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <div className="space-y-2">
              {payouts.length > 0 ? (
                payouts.map((pa) => (
                  <div key={pa.id} className="p-3.5 rounded-xl border border-slate-200 flex items-center justify-between text-sm">
                    <div>
                      <div className="font-medium text-slate-900">
                        {pa.kind === 'bank' ? `Bank · ••••${pa.last4} (${pa.ifsc})` : `UPI · ${pa.vpa_masked || pa.last4}`}
                      </div>
                      <div className="text-xs text-slate-500">{pa.holder_name}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      {pa.is_primary && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">Primary</span>
                      )}
                      <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 capitalize">
                        {pa.verification_status}
                      </span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 text-sm text-slate-500">
                  No settlement payout accounts linked yet.
                </div>
              )}
            </div>

            <form onSubmit={handleAddPayout} className="p-4 rounded-xl border border-slate-200 space-y-3">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPayoutKind('bank')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                  payoutKind === 'bank' ? 'bg-[#0B1F3A] text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                Bank Account
              </button>
              <button
                type="button"
                onClick={() => setPayoutKind('upi')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                  payoutKind === 'upi' ? 'bg-[#0B1F3A] text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                UPI VPA
              </button>
            </div>
            <input
              type="text"
              value={holderName}
              onChange={(e) => setHolderName(e.target.value)}
              placeholder="Account holder name"
              className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm"
            />
            {payoutKind === 'bank' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder="Account number"
                  className="h-10 px-3 rounded-xl border border-slate-300 text-sm"
                />
                <input
                  type="text"
                  value={ifsc}
                  onChange={(e) => setIfsc(e.target.value.toUpperCase())}
                  placeholder="IFSC (e.g. HDFC0001234)"
                  className="h-10 px-3 rounded-xl border border-slate-300 text-sm font-mono uppercase"
                />
              </div>
            ) : (
              <input
                type="text"
                value={vpa}
                onChange={(e) => setVpa(e.target.value)}
                placeholder="business@okhdfc"
                className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm"
              />
            )}
            <button
              type="submit"
              disabled={busy}
              className="px-4 h-9 rounded-lg bg-[#0B1F3A] text-white text-sm font-medium cursor-pointer"
            >
              {payoutKind === 'bank' ? 'Add Bank Account' : 'Add UPI VPA'}
            </button>
          </form>
          </div>
        </div>
      )}
    </div>
  );
}
