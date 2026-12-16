import { useLocation, useSearchParams } from 'react-router-dom';
import { LocateFixed, Navigation, Route as RouteIcon } from 'lucide-react';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import { hasAnyPermission } from '../../lib/permissions';
import { LiveTrackingPage } from './LiveTrackingPage';
import { GpsDevicesPage } from './GpsDevicesPage';
import { ClientDutiesPage } from '../client-duties/ClientDutiesPage';

type TrackingTab = 'live' | 'devices' | 'trips';

const tabs: Array<{ id: TrackingTab; label: string; icon: typeof Navigation }> = [
  { id: 'live', label: 'Live Tracking', icon: Navigation },
  { id: 'devices', label: 'GPS Devices', icon: LocateFixed },
  { id: 'trips', label: 'Trip Tracking', icon: RouteIcon },
];

export function TrackingWorkspacePage() {
  const auth = useAuth();
  const { authMe } = auth;
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const canViewLive = hasAnyPermission(auth, [['operations', 'tracking', 'view'], ['operations', 'dispatch', 'view']]);
  const canViewDevices = hasAnyPermission(auth, [['operations', 'devices', 'view'], ['operations', 'devices', 'manage']]);
  const canViewTrips = serviceConfig.client && hasAnyPermission(auth, [['operations', 'bookings', 'view'], ['operations', 'dispatch', 'view']]);
  const availableTabs = tabs.filter((tab) => tab.id === 'live' ? canViewLive : tab.id === 'devices' ? canViewDevices : canViewTrips);
  const requestedTab = searchParams.get('tab') as TrackingTab | null;
  const legacyTab: TrackingTab = location.pathname === '/tracking/devices'
    ? 'devices'
    : location.pathname === '/client-duties'
      ? 'trips'
      : 'live';
  const activeTab = availableTabs.some((tab) => tab.id === requestedTab)
    ? requestedTab!
    : availableTabs.some((tab) => tab.id === legacyTab)
      ? legacyTab
      : availableTabs[0]?.id ?? 'live';

  return (
    <div className="space-y-4">
      {availableTabs.length > 1 && <nav aria-label="Tracking views" className="flex flex-wrap gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
        {availableTabs.map((tab) => {
          const Icon = tab.icon;
          return <button key={tab.id} type="button" onClick={() => setSearchParams((current) => { const next = new URLSearchParams(current); next.set('tab', tab.id); return next; })}
            aria-current={activeTab === tab.id ? 'page' : undefined}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${activeTab === tab.id ? 'bg-[var(--accent)] text-white' : 'text-[var(--muted)] hover:bg-[var(--page-bg)] hover:text-[var(--ink)]'}`}>
            <Icon className="h-4 w-4" />{tab.label}
          </button>;
        })}
      </nav>}
      {activeTab === 'live' && canViewLive && <LiveTrackingPage />}
      {activeTab === 'devices' && canViewDevices && <GpsDevicesPage />}
      {activeTab === 'trips' && canViewTrips && <ClientDutiesPage />}
    </div>
  );
}
