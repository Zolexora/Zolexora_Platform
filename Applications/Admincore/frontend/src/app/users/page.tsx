'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { fetchJson } from '@/lib/api';

type AdminRole = 'superadmin' | 'operations_admin' | 'security_reviewer' | 'security_config_admin' | 'email_operator' | 'auditor';
type AdminStatus = 'active' | 'suspended' | 'deactivated';
type AdminUser = { id: string; username: string; email: string; role: AdminRole; status: AdminStatus; is_platform_admin: boolean };
const roles: AdminRole[] = ['operations_admin', 'security_reviewer', 'security_config_admin', 'email_operator', 'auditor', 'superadmin'];
const labels: Record<AdminRole, string> = {
  superadmin: 'Superadmin', operations_admin: 'Operations admin', security_reviewer: 'Security reviewer',
  security_config_admin: 'Security config admin', email_operator: 'Email operator', auditor: 'Auditor',
};

export default function AdminUsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<AdminRole>('auditor');

  const loadUsers = useCallback(async () => {
    try {
      const result = await fetchJson<{ admins: AdminUser[] }>('/api/admin/users');
      setUsers(result.admins);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load administrator users.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadUsers(); }, [loadUsers]);

  const createUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true); setError(''); setNotice('');
    try {
      await fetchJson('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, email, password, role }) });
      setUsername(''); setEmail(''); setPassword(''); setRole('auditor');
      setNotice('Administrator account created. Share the password through your approved secure channel.');
      await loadUsers();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create administrator.');
    } finally { setSaving(false); }
  };

  const updateUser = async (user: AdminUser, nextRole: AdminRole, nextStatus: AdminStatus) => {
    setError(''); setNotice('');
    try {
      await fetchJson(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH', body: JSON.stringify({ role: nextRole, status: nextStatus }),
      });
      setNotice(`Updated ${user.email}.`);
      await loadUsers();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update administrator.'); }
  };

  return <section className="space-y-6">
    <header className="border-b border-[var(--border)] pb-4">
      <h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">Administrator users</h1>
      <p className="mt-1 text-sm text-[var(--muted)]">Create and manage platform administrator access. Changes are enforced by AuthGuard.</p>
    </header>
    {error && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">{error}</p>}
    {notice && <p role="status" className="rounded border border-[var(--success-border)] bg-[var(--success-soft)] p-3 text-sm text-[var(--success)]">{notice}</p>}

    <form onSubmit={createUser} className="grid gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] p-5 md:grid-cols-2">
      <div className="md:col-span-2"><h2 className="font-semibold text-[var(--ink)]">Create administrator</h2><p className="mt-1 text-xs text-[var(--muted)]">Use a unique username and a password with at least 12 characters.</p></div>
      <label className="space-y-1 text-sm text-[var(--muted)]">Username<input required minLength={3} maxLength={80} pattern="[A-Za-z0-9_.-]+" value={username} onChange={(e) => setUsername(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 py-2 text-[var(--ink)]" /></label>
      <label className="space-y-1 text-sm text-[var(--muted)]">Email<input required type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 py-2 text-[var(--ink)]" /></label>
      <label className="space-y-1 text-sm text-[var(--muted)]">Initial password<input required type="password" minLength={12} maxLength={1024} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 py-2 text-[var(--ink)]" /></label>
      <label className="space-y-1 text-sm text-[var(--muted)]">Role<select value={role} onChange={(e) => setRole(e.target.value as AdminRole)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 py-2 text-[var(--ink)]">{roles.map((item) => <option key={item} value={item}>{labels[item]}</option>)}</select></label>
      <div className="md:col-span-2"><button disabled={saving} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-ink)] disabled:opacity-60">{saving ? 'Creating…' : 'Create administrator'}</button></div>
    </form>

    <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-solid)]">
      <div className="border-b border-[var(--border)] px-5 py-4"><h2 className="font-semibold text-[var(--ink)]">Current administrators</h2></div>
      {loading ? <p className="p-5 text-sm text-[var(--muted)]">Loading administrators…</p> : users.length === 0 ? <p className="p-5 text-sm text-[var(--muted)]">No administrators found.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="text-xs uppercase text-[var(--muted)]"><tr><th className="px-5 py-3">Administrator</th><th className="px-5 py-3">Role</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Actions</th></tr></thead><tbody>{users.map((user) => <tr key={user.id} className="border-t border-[var(--border)]"><td className="px-5 py-3"><div className="font-medium text-[var(--ink)]">{user.username}</div><div className="text-xs text-[var(--muted)]">{user.email}</div></td><td className="px-5 py-3"><select aria-label={`Role for ${user.email}`} value={user.role} onChange={(e) => void updateUser(user, e.target.value as AdminRole, user.status)} className="rounded border border-[var(--border)] bg-[var(--page-bg)] px-2 py-1 text-[var(--ink)]">{roles.map((item) => <option key={item} value={item}>{labels[item]}</option>)}</select></td><td className="px-5 py-3 capitalize text-[var(--ink)]">{user.status}</td><td className="px-5 py-3"><button onClick={() => void updateUser(user, user.role, user.status === 'active' ? 'suspended' : 'active')} className="rounded border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-soft)]">{user.status === 'active' ? 'Suspend' : 'Reactivate'}</button></td></tr>)}</tbody></table></div>}
    </div>
  </section>;
}
