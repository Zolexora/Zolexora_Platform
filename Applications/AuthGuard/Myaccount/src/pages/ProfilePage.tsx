import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { apiRequest, type StoredSession } from '../lib/api';

export function ProfilePage({ session }: { session: StoredSession }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [profile, setProfile] = useState<any>(null);
  const [activities, setActivities] = useState<Array<{ key: string; label: string }>>([]);

  const [displayName, setDisplayName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [activityPrimary, setActivityPrimary] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [logoUrl, setLogoUrl] = useState('');

  useEffect(() => {
    Promise.all([
      apiRequest<{ profile: any }>('/api/v1/me/profile'),
      apiRequest<{ groups: Array<{ key: string; label: string }> }>('/api/v1/activity-groups', { auth: false }),
    ])
      .then(([pRes, gRes]) => {
        const p = pRes.profile;
        setProfile(p);
        setDisplayName(p.display_name || '');
        setLegalName(p.legal_name || '');
        setTradeName(p.trade_name || '');
        setActivityPrimary(p.activity_primary || '');
        setAvatarUrl(p.avatar_url || '');
        setLogoUrl(p.logo_url || '');
        setActivities(gRes.groups || []);
      })
      .catch((e) => toast.error(e?.message || 'Failed to load profile'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="premium-card bg-white rounded-2xl border border-slate-200 p-8 flex items-center justify-center text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading profile...
      </div>
    );
  }

  const isOrg = profile?.account_type === 'organisation';
  const isMember = profile?.account_type === 'member';

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = isOrg
        ? {
            legal_name: legalName.trim() || undefined,
            trade_name: tradeName.trim() || null,
            activity_primary: activityPrimary || null,
            logo_url: logoUrl.trim() || null,
          }
        : {
            display_name: displayName.trim() || undefined,
            avatar_url: avatarUrl.trim() || null,
          };
      await apiRequest('/api/v1/me/profile', { method: 'PATCH', body: payload });
      toast.success('Profile saved');
    } catch (err: any) {
      toast.error(err?.message || 'Could not update profile');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">
          {isOrg ? 'Business & Organisation Profile' : 'Personal Info'}
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Zolexora ID: <span className="font-mono text-slate-700">{session.account.zolexora_id}</span>
        </p>
      </div>

      {isMember ? (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-800 space-y-1">
          <p className="font-medium">Managed by your organisation</p>
          <p>
            Scoped member accounts are managed by {session.org?.name || session.org?.zolexora_org_id} for{' '}
            <span className="font-mono">{profile?.product_scope || 'assigned product'}</span>. Contact your administrator to update your details.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.4fr)_320px] gap-6 items-start">
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Email</label>
                <input
                  type="text"
                  disabled
                  value={profile?.email || 'Not set'}
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Mobile</label>
                <input
                  type="text"
                  disabled
                  value={profile?.phone_number || 'Not set'}
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-600"
                />
              </div>
            </div>

            {!isOrg ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Full name</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Avatar URL (optional)</label>
                  <input
                    type="url"
                    value={avatarUrl}
                    onChange={(e) => setAvatarUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-slate-700 mb-1">Legal Business Name</label>
                  <input
                    type="text"
                    value={legalName}
                    onChange={(e) => setLegalName(e.target.value)}
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                  <p className="text-xs text-slate-500 mt-1">
                    Changing legal name sends previously verified PAN/GST checks back for review.
                  </p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Trade / Brand Name</label>
                  <input
                    type="text"
                    value={tradeName}
                    onChange={(e) => setTradeName(e.target.value)}
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Primary Business Activity</label>
                  <select
                    value={activityPrimary}
                    onChange={(e) => setActivityPrimary(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm bg-white"
                  >
                    <option value="">Select activity</option>
                    {activities.map((a) => (
                      <option key={a.key} value={a.key}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-slate-700 mb-1">Logo URL (optional)</label>
                  <input
                    type="url"
                    value={logoUrl}
                    onChange={(e) => setLogoUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={saving}
              className="px-5 h-10 rounded-xl bg-[#0B1F3A] hover:bg-[#143056] text-white text-sm font-medium cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save changes'}
            </button>
          </form>

          <aside className="rounded-2xl border border-slate-200 bg-slate-50/70 p-5 space-y-4">
            <div className="text-sm font-semibold text-slate-900">Identity Card</div>
            <div className="space-y-3 text-xs">
              <div>
                <div className="text-slate-500">Zolexora Handle</div>
                <div className="font-mono text-slate-900 font-medium mt-0.5">{session.account.zolexora_id}</div>
              </div>
              <div>
                <div className="text-slate-500">Account Classification</div>
                <div className="text-slate-900 font-medium mt-0.5 capitalize">{profile?.account_type || session.account.account_type}</div>
              </div>
              {isOrg && (
                <div>
                  <div className="text-slate-500">Registered PAN</div>
                  <div className="font-mono text-slate-900 font-medium mt-0.5">
                    {profile?.pan_last4 ? `XXXXXX${profile.pan_last4}` : 'Not linked'}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
