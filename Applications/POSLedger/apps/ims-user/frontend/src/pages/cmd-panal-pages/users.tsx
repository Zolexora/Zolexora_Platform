import React, { useEffect, useState } from 'react';
import { Users as UsersIcon, Search, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../lib/auth-context';
import { AUTH_SERVICE_PUBLIC_URL, MYACCOUNT_PUBLIC_URL } from '../../lib/runtime';

interface OrgMember {
  id: string;
  display_name?: string;
  legal_name?: string | null;
  email?: string | null;
  phone_number?: string | null;
  status?: string;
  product_scope?: string | null;
  roles?: { scope: string; key: string; name: string }[];
}

export default function OrgUsers() {
  const { authFetch, org } = useAuth();
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const loadMembers = async () => {
    if (!org?.zolexora_org_id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(
        `${AUTH_SERVICE_PUBLIC_URL()}/api/v1/organizations/${encodeURIComponent(org.zolexora_org_id)}/members?product=ims`,
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.detail || data.message || 'Could not load team members from Zolexora Account.');
        setLoading(false);
        return;
      }
      const data = await res.json();
      setMembers(Array.isArray(data.members) ? data.members : []);
    } catch {
      setError('Zolexora Auth Service is unreachable.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMembers();
  }, [org?.zolexora_org_id]);

  const filtered = members.filter((m) => {
    const q = search.toLowerCase().trim();
    if (!q) return true;
    const name = (m.legal_name || m.display_name || '').toLowerCase();
    const email = (m.email || '').toLowerCase();
    return name.includes(q) || email.includes(q);
  });

  const manageUrl = MYACCOUNT_PUBLIC_URL();

  return (
    <div className="p-6 space-y-6 overflow-y-auto flex-1 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
              <UsersIcon className="w-5 h-5 text-purple-400" />
              <span>Staff & Role Permissions (RBAC)</span>
            </h1>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30 font-mono">
              AUTH SERVICE
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Team members, invites, and IMS role assignments are managed centrally in your Zolexora Account.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadMembers}
            className="p-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-slate-300 transition"
            title="Refresh team"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {manageUrl && (
            <a
              href={manageUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold shadow-lg shadow-purple-900/30 transition"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Manage Staff in Zolexora Account</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
          {error}
        </div>
      )}

      <div className="p-3.5 bg-slate-900/40 border border-white/10 rounded-2xl flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search staff by name or email..."
            className="w-full bg-black/40 border border-white/10 rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
          />
        </div>
      </div>

      <div className="bg-slate-900/40 border border-white/10 rounded-2xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-black/40 border-b border-white/10 text-slate-400 font-medium">
                <th className="py-3 px-4">Staff Member</th>
                <th className="py-3 px-4">Email / Phone</th>
                <th className="py-3 px-4">Roles</th>
                <th className="py-3 px-4 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-slate-500">
                    {loading ? 'Loading team members...' : 'No IMS staff members found for this business.'}
                  </td>
                </tr>
              ) : (
                filtered.map((m) => {
                  const name = m.legal_name || m.display_name || m.email || m.phone_number || 'Staff';
                  const active = (m.status || 'active').toLowerCase() === 'active';
                  return (
                    <tr key={m.id} className="hover:bg-white/5 transition">
                      <td className="py-3 px-4 font-semibold text-white">{name}</td>
                      <td className="py-3 px-4 text-slate-300 font-mono text-[11px]">
                        {m.email || m.phone_number || '—'}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1">
                          {(m.roles || []).length > 0 ? (
                            m.roles!.map((r) => (
                              <span
                                key={`${r.scope}:${r.key}`}
                                className="px-2 py-0.5 rounded-md text-[10px] font-bold border bg-purple-500/20 text-purple-300 border-purple-500/30"
                              >
                                {r.name}
                              </span>
                            ))
                          ) : (
                            <span className="text-slate-500">Member</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium ${
                            active
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                              : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                          }`}
                        >
                          {active ? 'Active' : m.status}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
