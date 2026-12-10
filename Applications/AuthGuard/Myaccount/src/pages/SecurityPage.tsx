import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Laptop, Loader2, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';

export function SecurityPage() {
  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState<any[]>([]);
  const [attempts, setAttempts] = useState<any[]>([]);
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [busy, setBusy] = useState(false);

  const loadSecurity = async () => {
    setLoading(true);
    try {
      const [sRes, hRes] = await Promise.all([
        apiRequest<{ sessions: any[] }>('/api/v1/auth/sessions'),
        apiRequest<{ attempts: any[] }>('/api/v1/auth/login-history'),
      ]);
      setSessions(sRes.sessions || []);
      setAttempts(hRes.attempts || []);
    } catch (e: any) {
      toast.error(e?.message || 'Failed to load security data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSecurity();
  }, []);

  const handleStartMfa = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ secret: string; otpauth_url: string }>('/api/v1/auth/mfa/setup', {
        method: 'POST',
        body: {},
      });
      setMfaSetup(res);
    } catch (e: any) {
      toast.error(e?.message || 'Unable to start MFA setup');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/mfa/confirm', {
        method: 'POST',
        body: { code: mfaCode.trim() },
      });
      toast.success('Two-factor authentication enabled');
      setMfaSetup(null);
      setMfaCode('');
      await loadSecurity();
    } catch (e: any) {
      toast.error(e?.message || 'Invalid code');
    } finally {
      setBusy(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/mfa', {
        method: 'DELETE',
        body: { code: disableCode.trim() },
      });
      toast.success('Two-factor authentication removed');
      setDisableCode('');
      await loadSecurity();
    } catch (e: any) {
      toast.error(e?.message || 'Unable to remove MFA');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSession = async (id: string) => {
    try {
      await apiRequest(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast.success('Session signed out');
      await loadSecurity();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to revoke session');
    }
  };

  const handleRevokeOthers = async () => {
    try {
      const res = await apiRequest<{ revoked: number }>('/api/v1/auth/sessions/revoke-others', {
        method: 'POST',
        body: {},
      });
      toast.success(`Signed out ${res.revoked} other session(s)`);
      await loadSecurity();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to revoke other sessions');
    }
  };

  if (loading) {
    return (
      <div className="premium-card bg-white rounded-2xl border border-slate-200 p-8 flex items-center justify-center text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading security settings...
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      <div className="xl:col-span-5 premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[#0B1F3A]" />
          <h1 className="text-xl font-semibold text-slate-900">Two-Factor Authentication (TOTP)</h1>
        </div>
        <p className="text-sm text-slate-500">
          Protect your Zolexora account with an authenticator app such as Google Authenticator, 1Password, or Bitwarden.
        </p>

        {!mfaSetup ? (
          <div className="flex flex-wrap gap-3 items-start">
            <button
              type="button"
              disabled={busy}
              onClick={handleStartMfa}
              className="px-4 h-10 rounded-xl bg-[#0B1F3A] text-white text-sm font-medium cursor-pointer"
            >
              Set up authenticator app
            </button>

            <form onSubmit={handleDisableMfa} className="flex gap-2 items-center">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                placeholder="6-digit code"
                className="h-10 w-32 px-3 rounded-xl border border-slate-300 text-sm font-mono text-center"
              />
              <button
                type="submit"
                disabled={busy || disableCode.length < 6}
                className="px-3.5 h-10 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-sm font-medium cursor-pointer"
              >
                Disable 2FA
              </button>
            </form>
          </div>
        ) : (
          <form onSubmit={handleConfirmMfa} className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 max-w-lg">
            <div className="text-sm font-medium text-slate-900">Add this setup key to your authenticator app:</div>
            <div className="premium-card p-2.5 rounded-lg bg-white border border-slate-200 font-mono text-sm select-all break-all">
              {mfaSetup.secret}
            </div>
            <p className="text-xs text-slate-500 break-all">URI: {mfaSetup.otpauth_url}</p>
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder="Enter 6-digit code"
                className="flex-1 h-10 px-3 rounded-xl border border-slate-300 text-sm font-mono"
              />
              <button
                type="submit"
                disabled={busy}
                className="px-4 h-10 rounded-xl bg-[#0B1F3A] text-white text-sm font-medium cursor-pointer"
              >
                Verify & Enable
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="xl:col-span-7 premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Laptop className="h-5 w-5 text-[#0B1F3A]" />
            <h2 className="text-lg font-semibold text-slate-900">Active Sessions</h2>
          </div>
          {sessions.length > 1 && (
            <button
              type="button"
              onClick={handleRevokeOthers}
              className="text-xs font-medium px-3 py-1.5 rounded-lg border border-slate-300 hover:bg-slate-50 cursor-pointer"
            >
              Sign out other devices
            </button>
          )}
        </div>

        <div className="space-y-2.5">
          {sessions.map((s) => (
            <div key={s.id} className="p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                  <span>{s.product || 'myaccount'}</span>
                  {s.current && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Current
                    </span>
                  )}
                  {s.mfa && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">MFA</span>
                  )}
                </div>
                <div className="text-xs text-slate-500 truncate mt-0.5">
                  {s.ip || 'Unknown IP'} · {s.user_agent || 'Browser session'}
                </div>
              </div>
              {!s.current && (
                <button
                  type="button"
                  onClick={() => handleRevokeSession(s.id)}
                  className="p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-red-50 cursor-pointer"
                  title="Revoke session"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="xl:col-span-12 premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-[#0B1F3A]" />
          <h2 className="text-lg font-semibold text-slate-900">Recent Sign-in Activity</h2>
        </div>
        {attempts.length === 0 ? (
          <p className="text-sm text-slate-500">No recent sign-in activity recorded.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {attempts.slice(0, 10).map((a: any, idx: number) => (
              <div key={a.id || idx} className="p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-3 text-sm">
                <div>
                  <span className="font-medium text-slate-800">{a.succeeded ? 'Successful login' : 'Failed login attempt'}</span>
                  <span className="text-xs text-slate-500 ml-2">{a.ip || ''}</span>
                </div>
                <span className="text-xs text-slate-400 shrink-0">
                  {a.created_at ? new Date(a.created_at).toLocaleString() : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
