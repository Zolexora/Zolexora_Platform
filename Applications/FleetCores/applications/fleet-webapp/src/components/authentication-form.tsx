import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import { Building2, ShieldAlert, Loader2, Truck, ArrowRight } from 'lucide-react';
import type { WorkspaceType } from '../types';
import { useAuth } from '../features/auth/useAuth';
import { apiClient } from '../lib/api';
import { setActiveOrgId } from '../lib/session';

const inputClass =
  'w-full rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-sm text-white placeholder-slate-600 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500';
const buttonClass =
  'w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 py-2.5 px-4 text-sm font-semibold text-white transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
const secondaryButtonClass =
  'w-full flex items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 hover:border-cyan-500 py-2.5 px-4 text-sm font-medium text-white transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
const linkClass = 'text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer';

function mapBusinessKindToTmsType(kind?: string | null): string {
  switch ((kind || '').toLowerCase()) {
    case 'individual':
      return 'Freelancer / Individual';
    case 'proprietor':
    case 'sole_proprietorship':
      return 'Sole Proprietorship / Proprietor';
    case 'llp':
      return 'Limited Liability Partnership (LLP)';
    case 'partnership':
      return 'Partnership Firm';
    case 'huf':
      return 'Hindu Undivided Family (HUF)';
    case 'trust':
      return 'Trust';
    case 'society':
    case 'association':
      return 'Society';
    case 'government':
    case 'public_body':
      return 'Government Organisation';
    case 'company':
    default:
      return 'Private Limited Company';
  }
}

function ErrorBox({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <div className="rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-400 flex items-start gap-2">
      <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
      <span>{message}</span>
    </div>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-7 shadow-2xl backdrop-blur space-y-4">
      <div className="text-center">
        <h2 className="text-xl font-bold text-white tracking-tight">{title}</h2>
        <p className="text-xs text-slate-400 mt-1">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

/** First-time Fleetcores workspace setup once a Zolexora session returns without a Fleetcores organisation. */
function WorkspaceSetup() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { businessSession, authMe, signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workspaceType, setWorkspaceType] = useState<WorkspaceType>('SERVICE_PROVIDER');
  const [workspaceName, setWorkspaceName] = useState(
    () => businessSession?.org?.name || authMe?.org_name || authMe?.full_name || '',
  );

  const isOwner =
    !authMe?.zolexora_org_id ||
    authMe?.is_commander ||
    businessSession?.org?.role === 'owner' ||
    authMe?.role_code === 'owner';

  if (!isOwner) {
    return (
      <Card title="Fleetcores workspace not set up" subtitle={businessSession?.org?.zolexora_org_id || ''}>
        <p className="text-sm text-slate-300 text-center">
          Your business owner hasn&apos;t initialized Zolexora Fleetcores for{' '}
          <strong>{businessSession?.org?.name || 'your organisation'}</strong> yet.
        </p>
        <div className="flex flex-col gap-2 pt-2">
          <button type="button" className={buttonClass} onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </Card>
    );
  }

  return (
    <Card
      title="Initialize Fleetcores Workspace"
      subtitle={[businessSession?.org?.name || authMe?.org_name, businessSession?.org?.zolexora_org_id || authMe?.zolexora_org_id].filter(Boolean).join(' · ') || 'Choose your Fleetcores workspace mode'}
    >
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          setBusy(true);
          try {
            const created = await apiClient<{ organisation: { id: string; workspace_type: WorkspaceType } }>('/api/v1/onboarding', {
              method: 'POST',
              body: JSON.stringify({
                name: workspaceName.trim() || businessSession?.org?.name || 'Zolexora Fleetcores',
                organisation_type: mapBusinessKindToTmsType(authMe?.business_kind),
                workspace_type: workspaceType,
                zolexora_org_id: businessSession?.org?.zolexora_org_id || authMe?.zolexora_org_id || undefined,
              }),
            });
            setActiveOrgId(created.organisation.id);
            await queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] });
            navigate('/dashboard', { replace: true });
          } catch (err: any) {
            setError(err?.message || 'Unable to initialize Fleetcores workspace.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block text-xs font-medium text-slate-300">
          Workspace Display Name
          <input
            type="text"
            minLength={2}
            maxLength={160}
            required
            className={`${inputClass} mt-1.5`}
            value={workspaceName}
            onChange={(e) => setWorkspaceName(e.target.value)}
          />
        </label>

        <div>
          <p className="mb-2 text-xs font-medium text-slate-300">
            How will {businessSession?.org?.name || 'your organisation'} use Fleetcores?
          </p>
          <div className="grid grid-cols-2 gap-3">
            {(['SERVICE_PROVIDER', 'CLIENT'] as const).map((wt) => (
              <button
                key={wt}
                type="button"
                onClick={() => setWorkspaceType(wt)}
                className={`flex flex-col items-center gap-1.5 rounded-xl border p-4 text-sm font-semibold transition cursor-pointer ${
                  workspaceType === wt
                    ? 'border-cyan-500 bg-cyan-500/10 text-white'
                    : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-600'
                }`}
              >
                {wt === 'SERVICE_PROVIDER' ? <Truck className="w-5 h-5" /> : <Building2 className="w-5 h-5" />}
                {wt === 'SERVICE_PROVIDER' ? 'Service Provider' : 'Client'}
                <span className="text-[10px] font-normal text-slate-500">
                  {wt === 'SERVICE_PROVIDER' ? 'Manage fleet & dispatch' : 'Book & track transport'}
                </span>
              </button>
            ))}
          </div>
        </div>

        <ErrorBox message={error} />

        <button type="submit" className={buttonClass} disabled={busy}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Launch Fleetcores Workspace'}
        </button>

        <div className="flex justify-center pt-1">
          <button type="button" className={linkClass} onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </form>
    </Card>
  );
}

/**
 * Zolexora Fleetcores v2 authentication screen styled in the classic dark card theme:
 * - Launches OAuth2 PKCE login / signup on myaccount.zolexora.com
 * - Handles post-callback Fleetcores workspace initialization when needed
 */
export function AuthenticationForm() {
  const navigate = useNavigate();
  const { startOAuthSignIn, myAccountUrl } = useZolexoraAuth();
  const { businessSession, authMe, isLoading } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoading && businessSession && authMe?.organisation_id) {
      navigate('/dashboard', { replace: true });
    }
  }, [businessSession, authMe, isLoading, navigate]);

  if (isLoading) {
    return <Loader2 className="h-8 w-8 animate-spin text-slate-400" />;
  }

  if (businessSession && authMe && !authMe.organisation_id) {
    return (
      <div className="w-full max-w-md mx-auto">
        <WorkspaceSetup />
      </div>
    );
  }

  const handleLaunch = async (mode: 'login' | 'signup') => {
    setError(null);
    if (!startOAuthSignIn) {
      setError('Authentication client is not initialized.');
      return;
    }
    setBusy(true);
    try {
      await startOAuthSignIn({
        product: 'tms',
        redirectUri: `${window.location.origin}/auth/callback`,
        returnTo: window.location.origin,
        mode,
      });
    } catch (err: any) {
      setError(err?.message || 'Unable to redirect to Zolexora Account.');
      setBusy(false);
    }
  };

  return (
    <div className="w-full max-w-md mx-auto">
      <Card title="Sign in or create an account" subtitle="Zolexora Fleetcores · Owners, staff, drivers & clients sign in with one Zolexora Account">
        <div className="space-y-4">
          <ErrorBox message={error} />

          <button type="button" className={buttonClass} disabled={busy} onClick={() => void handleLaunch('login')}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Continue with Zolexora Account'}
            {!busy && <ArrowRight className="w-4 h-4" />}
          </button>

          <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-slate-500">
            <span className="h-px flex-1 bg-slate-800" />
            or
            <span className="h-px flex-1 bg-slate-800" />
          </div>

          <button
            type="button"
            className={secondaryButtonClass}
            disabled={busy}
            onClick={() => void handleLaunch('signup')}
          >
            <Building2 className="w-4 h-4 text-cyan-400" />
            Create Personal or Business Account
          </button>

          <p className="text-[11px] text-center text-slate-500 pt-1">
            Secured via central OAuth2 PKCE SSO
            {myAccountUrl ? ` · ${myAccountUrl.replace(/^https?:\/\//, '')}` : ''}
          </p>
        </div>
      </Card>
    </div>
  );
}
