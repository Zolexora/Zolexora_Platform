import { useState } from 'react';
import { ComplianceDashboard } from '@/features/compliance/ComplianceDashboard';
import { ComplianceRuleManager } from '@/features/compliance/ComplianceRuleManager';
import { VehiclesPage } from '@/features/fleet/VehiclesPage';
import { DriversPage } from '@/features/fleet/DriversPage';
import { CustomersPage } from '@/features/fleet/CustomersPage';
import { VendorsPage } from '@/features/fleet/VendorsPage';
import { useAuth } from '@/features/auth/useAuth';
import { hasAnyPermission } from '@/lib/permissions';

type ComplianceTab = 'overview' | 'vehicles' | 'drivers' | 'clients' | 'vendors' | 'rules';

export default function CompliancePage() {
  const auth = useAuth();
  const [activeTab, setActiveTab] = useState<ComplianceTab>('overview');

  const canManageRules =
    auth.isCommander ||
    auth.hasPermission('compliance', 'records', 'manage_rules') ||
    auth.hasAuthPermission('compliance.manage_rules');
  const canVehicles = hasAnyPermission(auth, [['fleet', 'vehicles', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]);
  const canDrivers = hasAnyPermission(auth, [['fleet', 'drivers', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]);
  const canClients = hasAnyPermission(auth, [['crm', 'clients', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]);
  const canVendors = hasAnyPermission(auth, [['crm', 'vendors', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]);

  const tabs: Array<{ id: ComplianceTab; label: string }> = [
    { id: 'overview', label: 'Compliance Overview' },
    ...(canVehicles ? [{ id: 'vehicles' as const, label: 'Vehicles' }] : []),
    ...(canDrivers ? [{ id: 'drivers' as const, label: 'Drivers' }] : []),
    ...(canClients ? [{ id: 'clients' as const, label: 'Clients' }] : []),
    ...(canVendors ? [{ id: 'vendors' as const, label: 'Vendors' }] : []),
    ...(canManageRules ? [{ id: 'rules' as const, label: 'Rule Configuration' }] : []),
  ];

  const resolvedTab = tabs.some((t) => t.id === activeTab) ? activeTab : 'overview';

  return (
    <div className="flex-1 space-y-6">
      <div className="flex flex-col space-y-2">
        <h2 className="text-3xl font-bold tracking-tight">Compliance &amp; Party Management</h2>
        <p className="text-silver-500">
          Centralised management for vehicles, drivers, clients, vendors, statutory documents, and compliance rules.
        </p>
      </div>

      <div className="border-b border-silver-900 overflow-x-auto">
        <nav className="-mb-px flex space-x-6">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap border-b-2 py-4 px-1 text-sm font-medium transition ${
                resolvedTab === tab.id
                  ? 'border-cyan-500 text-white'
                  : 'border-transparent text-silver-500 hover:border-silver-800 hover:text-silver-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      <div className="pt-2">
        {resolvedTab === 'overview' && <ComplianceDashboard />}
        {resolvedTab === 'vehicles' && <VehiclesPage />}
        {resolvedTab === 'drivers' && <DriversPage complianceOnly />}
        {resolvedTab === 'clients' && <CustomersPage complianceOnly />}
        {resolvedTab === 'vendors' && <VendorsPage complianceOnly />}
        {resolvedTab === 'rules' && <ComplianceRuleManager />}
      </div>
    </div>
  );
}
