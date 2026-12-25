import { useMemo } from 'react';
import { Briefcase, Building2, ChevronRight, ClipboardList, Download, ExternalLink, FileText, Settings, Shield, Users } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import {
  canManageMembers,
  canManageRoles,
  canViewBookingServiceSettings,
  canViewGeneralSettings,
  canViewOperatingUnits,
  canViewOrgProfile,
  canViewRateCardSettings,
} from '../../lib/permissions';
import { MYACCOUNT_PUBLIC_URL } from '../../lib/runtime';
import { WorkspaceSettingsPage } from '../organization/WorkspaceSettingsPage';
import { RolesPage } from '../organization/RolesPage';
import { MembersPage } from '../organization/MembersPage';
import { OperatingUnitsPage } from '../operations/OperatingUnitsPage';
import { OurServicesPage } from '../operations/OurServicesPage';
import { RateCardsPage } from '../rate-cards/RateCardsPage';
import { MasterSheetSettingsPage } from './MasterSheetSettingsPage';
import { ExportSettingsPage } from './ExportSettingsPage';

type SettingsSection = 'organisation' | 'operating-units' | 'services' | 'master-sheet' | 'export-settings' | 'rate-cards' | 'members' | 'roles';

interface SettingsSectionDefinition {
  key: SettingsSection;
  label: string;
  description: string;
  icon: typeof Settings;
  allow: (auth: ReturnType<typeof useAuth>) => boolean;
  group: 'Workspace' | 'Access';
}

const SECTION_DEFINITIONS: SettingsSectionDefinition[] = [
  {
    key: 'organisation',
    label: 'Organisation profile & security',
    description: 'Workspace identity, service modes, booking rules, and security links.',
    icon: Building2,
    allow: canViewOrgProfile,
    group: 'Workspace',
  },
  {
    key: 'operating-units',
    label: 'Operating units',
    description: 'Branches, divisions, and dispatch hubs for this account.',
    icon: Building2,
    allow: canViewOperatingUnits,
    group: 'Workspace',
  },
  {
    key: 'members',
    label: 'Members & access',
    description: 'Invite people, create logins, and manage member access.',
    icon: Users,
    allow: canManageMembers,
    group: 'Access',
  },
  {
    key: 'services',
    label: 'Booking services',
    description: 'Create and configure the services available for bookings.',
    icon: Briefcase,
    allow: canViewBookingServiceSettings,
    group: 'Workspace',
  },
  {
    key: 'master-sheet',
    label: 'Master Sheet',
    description: 'Configure shared booking columns and calculated fields.',
    icon: ClipboardList,
    allow: canViewBookingServiceSettings,
    group: 'Workspace',
  },
  {
    key: 'export-settings',
    label: 'Export settings',
    description: 'Add and edit booking export configurations by service.',
    icon: Download,
    allow: canViewBookingServiceSettings,
    group: 'Workspace',
  },
  {
    key: 'rate-cards',
    label: 'Rate Cards',
    description: 'Manage party rate cards (Per Duty / Per Booking) and Sub ratecards.',
    icon: FileText,
    allow: canViewRateCardSettings,
    group: 'Workspace',
  },
  {
    key: 'roles',
    label: 'Roles & permissions',
    description: 'Configure business and FleetCores roles for this account.',
    icon: Shield,
    allow: canManageRoles,
    group: 'Access',
  },
];

export function GeneralSettingsPage() {
  const auth = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const accountUrl = MYACCOUNT_PUBLIC_URL();
  const availableSections = useMemo(
    () => SECTION_DEFINITIONS.filter((section) => section.allow(auth)),
    [auth],
  );
  const requestedSection = searchParams.get('section') as SettingsSection | null;
  const activeSection = availableSections.find((section) => section.key === requestedSection) ?? availableSections[0];

  if (!canViewGeneralSettings(auth) || !activeSection) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-rose-800/40 bg-slate-900/70 p-8 text-center">
        <h1 className="text-lg font-semibold text-white">General Settings Restricted</h1>
        <p className="mt-2 text-sm text-slate-400">
          Your role does not have access to settings for the current account.
        </p>
      </div>
    );
  }

  const chooseSection = (key: SettingsSection) => {
    setSearchParams({ section: key });
  };

  const ActiveIcon = activeSection.icon;

  return (
    <div className="w-full space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <div className="rounded-xl border border-cyan-700/40 bg-cyan-950/40 p-2.5 text-cyan-300">
              <Settings className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-white">General settings</h1>
              <p className="mt-1 text-sm text-slate-400">
                Manage settings for the currently selected FleetCores account.
              </p>
            </div>
          </div>
        </div>
        <a
          href={`${accountUrl}/profile`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-800"
        >
          Manage Zolexora account
          <ExternalLink className="h-3.5 w-3.5 text-cyan-400" />
        </a>
      </header>

      <div className="grid w-full gap-4 xl:grid-cols-[260px_minmax(0,1fr)] xl:items-start">
        <aside className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 xl:sticky xl:top-24">
          <div className="border-b border-slate-800 px-3 pb-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Current account</p>
            <p className="mt-1 truncate text-sm font-semibold text-white">
              {auth.organisation?.name || auth.businessSession?.account?.legal_name || 'FleetCores account'}
            </p>
            <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
              {auth.zolexoraOrgId || auth.businessSession?.account?.zolexora_id || 'Selected workspace'}
            </p>
          </div>

          {(['Workspace', 'Access'] as const).map((group) => {
            const sections = availableSections.filter((section) => section.group === group);
            if (sections.length === 0) return null;
            return (
              <div key={group} className="mt-3 space-y-1">
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{group}</p>
                {sections.map((section) => {
                  const Icon = section.icon;
                  const active = section.key === activeSection.key;
                  return (
                    <button
                      key={section.key}
                      type="button"
                      onClick={() => chooseSection(section.key)}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition ${
                        active
                          ? 'bg-cyan-600/15 text-cyan-200 ring-1 ring-cyan-500/30'
                          : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-cyan-300' : 'text-slate-500'}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold">{section.label}</span>
                        <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">{section.description}</span>
                      </span>
                      <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-cyan-300' : 'text-slate-600'}`} />
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>

        <section className="min-w-0">
          <div className="mb-4 flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/40 px-5 py-4">
            <ActiveIcon className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-semibold text-white">{activeSection.label}</h2>
              <p className="mt-0.5 text-xs text-slate-500">{activeSection.description}</p>
            </div>
          </div>

          {activeSection.key === 'organisation' && <WorkspaceSettingsPage />}
          {activeSection.key === 'operating-units' && <OperatingUnitsPage />}
          {activeSection.key === 'services' && <OurServicesPage />}
          {activeSection.key === 'master-sheet' && <MasterSheetSettingsPage />}
          {activeSection.key === 'export-settings' && <ExportSettingsPage />}
          {activeSection.key === 'rate-cards' && <RateCardsPage />}
          {activeSection.key === 'members' && <MembersPage />}
          {activeSection.key === 'roles' && <RolesPage />}
        </section>
      </div>
    </div>
  );
}
