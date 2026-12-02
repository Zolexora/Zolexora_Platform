import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Building2,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Package,
  Sliders,
  Truck,
  Users,
} from 'lucide-react';
import { canViewOperatingUnits } from '../../lib/permissions';
import { toast } from 'sonner';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig, type ServiceConfig } from '../../lib/serviceConfig';
import { apiClient } from '../../lib/api';
import { clearBootstrapCache } from '../../lib/session';
import { MYACCOUNT_PUBLIC_URL } from '../../lib/runtime';
import {
  BookingFieldSchemaEditor,
  type SchemaDraftValue,
} from '../../components/BookingFieldSchemaEditor';
import {
  PRESET_DEFAULTS,
  listBookingFieldSchemas,
  upsertBookingFieldSchema,
  validateSchemaDraft,
} from '../booking-field-schemas/api';
import { getCentralOrganisation } from '../../lib/authServiceApi';

interface BookingAutomationSettings {
  auto_confirm_requested_bookings: boolean;
}

export function WorkspaceSettingsPage() {
  const queryClient = useQueryClient();
  const auth = useAuth();
  const {
    isCommander,
    organisation,
    zolexoraOrgId,
    authMe,
  } = auth;
  const runtime = useApplicationRuntime();
  const currentServiceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);

  const serviceConfigMutation = useMutation({
    mutationFn: (next: ServiceConfig) =>
      apiClient<ServiceConfig>('/api/v1/application/service-config', {
        method: 'PUT',
        body: JSON.stringify(next),
      }),
    onSuccess: () => {
      clearBootstrapCache();
      queryClient.invalidateQueries({ queryKey: ['application-runtime'] });
      queryClient.invalidateQueries({ queryKey: ['auth-bootstrap'] });
      window.location.reload();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const handleToggleServiceConfig = (patch: Partial<ServiceConfig>) => {
    const next: ServiceConfig = { ...currentServiceConfig, ...patch };
    if (patch.service_provider === true && !next.cargo && !next.passenger) {
      next.cargo = true;
      next.passenger = true;
    }
    if (!next.service_provider && !next.client) {
      toast.error('At least one mode (Service Provider or Client) must remain enabled.');
      return;
    }
    serviceConfigMutation.mutate(next);
  };

  const accountUrl = MYACCOUNT_PUBLIC_URL();

  const { data: bookingAutomation } = useQuery({
    queryKey: ['booking-automation-settings'],
    queryFn: () => apiClient<BookingAutomationSettings>('/api/v1/organisations/booking-settings'),
  });
  const bookingAutomationMutation = useMutation({
    mutationFn: (autoConfirm: boolean) =>
      apiClient<BookingAutomationSettings>('/api/v1/organisations/booking-settings', {
        method: 'PUT',
        body: JSON.stringify({ auto_confirm_requested_bookings: autoConfirm }),
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(['booking-automation-settings'], next);
      toast.success(next.auto_confirm_requested_bookings ? 'Requested bookings will now auto-confirm.' : 'Requested bookings now require manual confirmation.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const { data: centralData } = useQuery({
    queryKey: ['central-org', zolexoraOrgId],
    queryFn: () => getCentralOrganisation(zolexoraOrgId!),
    enabled: !!zolexoraOrgId,
  });

  const org = centralData?.organization;

  const [selfSchemaDraft, setSelfSchemaDraft] = useState<SchemaDraftValue>({
    schema_name: '',
    preset_type: 'PASSENGER_STANDARD',
    standard_fields: { ...PRESET_DEFAULTS.PASSENGER_STANDARD },
    custom_fields: [],
  });

  const { data: orgSelfSchemas = [] } = useQuery({
    queryKey: ['booking-field-schemas', 'ORG_SELF'],
    queryFn: () => listBookingFieldSchemas('ORG_SELF'),
  });

  useEffect(() => {
    const existing = orgSelfSchemas[0];
    if (existing) {
      setSelfSchemaDraft({
        schema_name: existing.schema_name,
        preset_type: existing.preset_type,
        standard_fields: existing.standard_fields,
        custom_fields: existing.custom_fields || [],
      });
    }
  }, [orgSelfSchemas]);

  const saveSelfSchemaMutation = useMutation({
    mutationFn: () =>
      upsertBookingFieldSchema({
        schema_scope: 'ORG_SELF',
        partner_id: organisation?.id,
        schema_name: selfSchemaDraft.schema_name.trim(),
        preset_type: selfSchemaDraft.preset_type,
        standard_fields: selfSchemaDraft.standard_fields,
        custom_fields: selfSchemaDraft.custom_fields.map(({ locked: _l, ...rest }) => rest),
      }),
    onSuccess: () => {
      toast.success('Organisation booking field schema saved.');
      queryClient.invalidateQueries({ queryKey: ['booking-field-schemas'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const verificationEntries = Object.entries(authMe?.verification || {});

  return (
    <div className="space-y-8 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Organisation Profile &amp; Security</h1>
          <p className="text-sm text-slate-400">
            Centralised business profile, service type features, operating units, PAN classification, MFA policy, and ownership.
          </p>
        </div>
        {canViewOperatingUnits(auth) && (
          <Link
            to="/orgprofile/operating-units"
            className="inline-flex items-center gap-2 rounded-xl border border-cyan-700/40 bg-cyan-950/30 px-4 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-900/40 transition"
          >
            <Building2 className="h-4 w-4" />
            Manage Operating Units
          </Link>
        )}
      </div>

      {/* Service Type & Feature Configuration */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6 space-y-5">
        <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <Sliders className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-lg font-semibold text-white">Service Type &amp; Features</h2>
              <p className="text-xs text-slate-400">
                Select active workspace modes and service lines. Toggling any option saves and refreshes the workspace immediately.
              </p>
            </div>
          </div>
          {serviceConfigMutation.isPending && (
            <span className="inline-flex items-center gap-1.5 text-xs text-cyan-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Applying &amp; refreshing…
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Service Provider Card + Cargo & Passenger subsections */}
          <div
            className={`rounded-xl border p-4 space-y-4 transition ${
              currentServiceConfig.service_provider
                ? 'border-cyan-500/50 bg-cyan-950/15'
                : 'border-slate-800 bg-slate-950/50'
            }`}
          >
            <button
              type="button"
              disabled={serviceConfigMutation.isPending}
              onClick={() =>
                handleToggleServiceConfig({
                  service_provider: !currentServiceConfig.service_provider,
                })
              }
              className="flex w-full items-start justify-between gap-3 text-left disabled:opacity-60"
            >
              <div className="flex items-start gap-3">
                <div className="rounded-lg bg-navy-800/60 p-2 text-cyan-300">
                  <Truck className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">Service Provider</div>
                  <div className="text-xs text-slate-400">
                    Fleet, bookings, duties, dispatch tower, billing &amp; vendor settlements.
                  </div>
                </div>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                  currentServiceConfig.service_provider
                    ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                    : 'border-slate-700 bg-slate-800 text-slate-400'
                }`}
              >
                {currentServiceConfig.service_provider ? 'Enabled' : 'Disabled'}
              </span>
            </button>

            {/* Subsections: Cargo & Passenger */}
            <div className="border-t border-slate-800/80 pt-3 pl-2 space-y-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Service Provider Subsections
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!currentServiceConfig.service_provider || serviceConfigMutation.isPending}
                  onClick={() =>
                    handleToggleServiceConfig({ cargo: !currentServiceConfig.cargo })
                  }
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition disabled:opacity-40 ${
                    currentServiceConfig.cargo && currentServiceConfig.service_provider
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Package className="h-3.5 w-3.5" />
                    Cargo
                  </span>
                  <span className="text-[10px] font-semibold">
                    {currentServiceConfig.cargo ? 'ON' : 'OFF'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!currentServiceConfig.service_provider || serviceConfigMutation.isPending}
                  onClick={() =>
                    handleToggleServiceConfig({ passenger: !currentServiceConfig.passenger })
                  }
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition disabled:opacity-40 ${
                    currentServiceConfig.passenger && currentServiceConfig.service_provider
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" />
                    Passenger
                  </span>
                  <span className="text-[10px] font-semibold">
                    {currentServiceConfig.passenger ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* Client Card */}
          <div
            className={`rounded-xl border p-4 flex flex-col justify-between transition ${
              currentServiceConfig.client
                ? 'border-cyan-500/50 bg-cyan-950/15'
                : 'border-slate-800 bg-slate-950/50'
            }`}
          >
            <button
              type="button"
              disabled={serviceConfigMutation.isPending}
              onClick={() =>
                handleToggleServiceConfig({ client: !currentServiceConfig.client })
              }
              className="flex w-full items-start justify-between gap-3 text-left disabled:opacity-60"
            >
              <div className="flex items-start gap-3">
                <div className="rounded-lg bg-cyan-950/60 p-2 text-cyan-300">
                  <Building2 className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">Client</div>
                  <div className="text-xs text-slate-400">
                    Book transport, live trip tracking, client invoices &amp; payments inside this unified workspace.
                  </div>
                </div>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
                  currentServiceConfig.client
                    ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                    : 'border-slate-700 bg-slate-800 text-slate-400'
                }`}
              >
                {currentServiceConfig.client ? 'Enabled' : 'Disabled'}
              </span>
            </button>
            <div className="mt-4 pt-3 border-t border-slate-800/80 text-[11px] text-slate-500">
              Can be enabled alongside Service Provider or used standalone in the same unified portal.
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6">
        <div className="flex items-start justify-between gap-6">
          <div>
            <h2 className="text-lg font-semibold text-white">Booking Approval</h2>
            <p className="mt-1 max-w-2xl text-xs text-slate-400">
              Automatically confirm client-submitted booking requests. A request is confirmed only when an active paired rate card for its client and service can be locked.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={bookingAutomation?.auto_confirm_requested_bookings ?? false}
            disabled={!isCommander || bookingAutomationMutation.isPending || !bookingAutomation}
            onClick={() => bookingAutomationMutation.mutate(!bookingAutomation?.auto_confirm_requested_bookings)}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ${
              bookingAutomation?.auto_confirm_requested_bookings ? 'bg-cyan-600' : 'bg-slate-700'
            }`}
          >
            <span className={`inline-block h-5 w-5 rounded-full bg-white transition ${
              bookingAutomation?.auto_confirm_requested_bookings ? 'translate-x-6' : 'translate-x-1'
            }`} />
          </button>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          {!isCommander
            ? 'Only the workspace Commander can change this setting.'
            : bookingAutomation?.auto_confirm_requested_bookings
              ? 'Enabled — valid client requests are confirmed immediately.'
              : 'Disabled — client requests remain REQUESTED until a provider confirms them.'}
        </p>
      </div>

      {/* Legacy Workspace Link Banner */}
      {/* Centralised Business Account Summary (managed at myaccount.zolexora.com) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <Building2 className="h-6 w-6 text-cyan-400" />
            <div>
              <h2 className="text-lg font-semibold text-white">{org?.name || organisation?.name || 'Organisation Profile'}</h2>
              <p className="text-xs font-mono text-slate-400">
                {zolexoraOrgId || organisation?.id} {org?.business_kind ? `· ${org.business_kind}` : ''}
                {org?.pan_last4 ? ` · PAN •••••${org.pan_last4}` : ''}
              </p>
            </div>
          </div>
          {verificationEntries.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {verificationEntries.map(([check, status]) => (
                <span
                  key={check}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium border ${
                    status === 'verified'
                      ? 'border-emerald-700/40 bg-emerald-950/40 text-emerald-300'
                      : 'border-slate-700 bg-slate-950 text-slate-400'
                  }`}
                >
                  {status === 'verified' && <CheckCircle2 className="h-3 w-3" />}
                  {check}: {status}
                </span>
              ))}
            </div>
          )}
        </div>

        <p className="text-sm text-slate-400">
          Legal name, trade name, official address, PAN/GST verification, payout accounts, and MFA security are managed centrally in your Zolexora Account.
        </p>

        <div className="flex flex-wrap gap-3">
          <a
            href={`${accountUrl}/profile`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-4 py-2 text-xs font-semibold text-white transition"
          >
            Edit Business Profile on Zolexora Account
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <a
            href={`${accountUrl}/verification`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-medium text-slate-200 transition"
          >
            Compliance PAN, KYC &amp; Payouts
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <a
            href={`${accountUrl}/security`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-medium text-slate-200 transition"
          >
            Security &amp; 2FA
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* Booking Form Fields (ORG_SELF) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Booking Form Fields (Self / Connected Client Rules)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Define mandatory &amp; custom fields for your own bookings and any Service Provider booking created for your organisation.
            </p>
          </div>
          <button
            type="button"
            disabled={saveSelfSchemaMutation.isPending}
            onClick={() => {
              const err = validateSchemaDraft(selfSchemaDraft.schema_name, selfSchemaDraft.custom_fields);
              if (err) {
                toast.error(err);
                return;
              }
              saveSelfSchemaMutation.mutate();
            }}
            className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            {saveSelfSchemaMutation.isPending ? 'Saving...' : 'Save Booking Schema'}
          </button>
        </div>
        <BookingFieldSchemaEditor value={selfSchemaDraft} onChange={setSelfSchemaDraft} />
      </div>
    </div>
  );
}
