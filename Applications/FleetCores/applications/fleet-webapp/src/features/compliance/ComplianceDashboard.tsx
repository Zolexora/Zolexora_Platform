import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useComplianceRecords, useComplianceRequirements, useVerifyComplianceRecord, useUpdateComplianceRecord } from './hooks';
import { ShieldCheck, ShieldAlert, FileWarning, Clock } from 'lucide-react';
import { ComplianceEntityType, ComplianceRecord, ComplianceStatus } from './api';
import { listCentralMembers, type CentralMember } from '@/lib/authServiceApi';
import { useAuth } from '@/features/auth/useAuth';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { SearchableSelect } from '../../components/SearchableSelect';

type RoleComplianceMember = {
  id: string;
  entity_type: Extract<ComplianceEntityType, 'DRIVER' | 'VENDOR' | 'CUSTOMER'>;
  name: string;
  zolexora_id: string;
  status: CentralMember['status'];
  role: string;
};

function toRoleComplianceMember(member: CentralMember): RoleComplianceMember | null {
  const role = member.roles.find((item) => item.scope === 'fleetcores');
  const roleKey = role?.key.toLowerCase();
  const entityType = roleKey === 'driver'
    ? 'DRIVER'
    : roleKey === 'vendor'
      ? 'VENDOR'
      : roleKey === 'client' || roleKey === 'customer'
        ? 'CUSTOMER'
        : null;
  if (!entityType) return null;

  return {
    id: member.id,
    entity_type: entityType,
    name: member.legal_name || member.display_name || member.email || member.phone_number || member.zolexora_id,
    zolexora_id: member.zolexora_id,
    status: member.status,
    role: role?.name || roleKey || entityType,
  };
}

const formatDate = (dateString: string) => {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: '2-digit', year: 'numeric' }).format(new Date(dateString));
};

export function ComplianceDashboard() {
  const auth = useAuth();
  const [statusFilter, setStatusFilter] = useState<ComplianceStatus | 'ALL'>('ALL');

  const { data: records = [], isLoading: recordsLoading } = useComplianceRecords();
  const verifyRecord = useVerifyComplianceRecord();
  const updateRecord = useUpdateComplianceRecord();

  const handleExportCSV = () => {
    if (recordsForView.length === 0) return;
    const headers = ['Entity', 'Entity ID', 'Requirement', 'Category', 'Status', 'Expiry Date', 'Last Updated'];
    const rows = recordsForView.map(record => {
      const req = reqMap.get(record.requirement_id);
      return [
        record.entity_type,
        record.entity_id,
        req?.name || 'Unknown',
        req?.category || 'Unknown',
        record.status,
        record.expiry_date || 'N/A',
        record.updated_at
      ];
    });
    
    const csvContent = [
      headers.join(','),
      ...rows.map(e => e.join(','))
    ].join('\n');
    
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `compliance_report_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const { data: requirements = [] } = useComplianceRequirements();
  const { data: centralMembers = [] } = useQuery({
    queryKey: ['compliance', 'central-role-members', auth.zolexoraOrgId],
    queryFn: () => listCentralMembers(auth.zolexoraOrgId!).catch(() => []),
    enabled: !!auth.zolexoraOrgId,
  });

  const reqMap = useMemo(() => new Map(requirements.map(r => [r.id, r])), [requirements]);
  const roleMembers = useMemo(
    () => centralMembers.map(toRoleComplianceMember).filter((member): member is RoleComplianceMember => !!member),
    [centralMembers],
  );
  const activeRequirements = useMemo(() => requirements.filter((requirement) => requirement.active), [requirements]);
  const memberMap = useMemo(
    () => new Map(roleMembers.map((member) => [`${member.entity_type}:${member.id}`, member])),
    [roleMembers],
  );
  const allComplianceRows = useMemo<ComplianceRecord[]>(() => {
    const existing = new Set(records.map((record) => `${record.entity_type}:${record.entity_id}:${record.requirement_id}`));
    const now = new Date().toISOString();
    const missing: ComplianceRecord[] = [];

    for (const member of roleMembers) {
      for (const requirement of activeRequirements) {
        if (requirement.entity_type !== member.entity_type) continue;
        const key = `${member.entity_type}:${member.id}:${requirement.id}`;
        if (existing.has(key)) continue;
        missing.push({
          id: `missing:${member.entity_type}:${member.id}:${requirement.id}`,
          organisation_id: '',
          requirement_id: requirement.id,
          entity_type: member.entity_type,
          entity_id: member.id,
          status: 'MISSING',
          created_at: now,
          updated_at: now,
        });
      }
    }

    return [...records, ...missing];
  }, [activeRequirements, records, roleMembers]);
  const recordsForView = useMemo(
    () => statusFilter === 'ALL' ? allComplianceRows : allComplianceRows.filter((record) => record.status === statusFilter),
    [allComplianceRows, statusFilter],
  );

  const stats = {
    valid: allComplianceRows.filter(r => r.status === 'VALID').length,
    expiring: allComplianceRows.filter(r => r.status === 'EXPIRING_SOON').length,
    missing: allComplianceRows.filter(r => r.status === 'MISSING').length,
    blocked: allComplianceRows.filter(r => ['EXPIRED', 'REJECTED'].includes(r.status) || (r.status === 'MISSING' && reqMap.get(r.requirement_id)?.blocking)).length,
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h1 className="text-3xl font-bold tracking-tight">Compliance Engine Dashboard</h1>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {/* Valid Records */}
        <div className="rounded-xl border border-silver-200 dark:border-silver-900 bg-white dark:bg-brand-near p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium uppercase tracking-wider text-silver-500">Valid Records</span>
            <ShieldCheck className="h-5 w-5 text-silver-300" />
          </div>
          <div className="mt-4">
            <span className="text-3xl font-bold">{stats.valid}</span>
            <p className="mt-1 text-xs text-silver-500">Currently compliant documents</p>
          </div>
        </div>
        
        {/* Expiring Soon */}
        <div className="rounded-xl border border-silver-200 dark:border-silver-900 bg-white dark:bg-brand-near p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium uppercase tracking-wider text-silver-500">Expiring Soon</span>
            <Clock className="h-5 w-5 text-silver-500" />
          </div>
          <div className="mt-4">
            <span className="text-3xl font-bold">{stats.expiring}</span>
            <p className="mt-1 text-xs text-silver-500">Expiring within 30 days</p>
          </div>
        </div>

        {/* Missing */}
        <div className="rounded-xl border border-silver-200 dark:border-silver-900 bg-white dark:bg-brand-near p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium uppercase tracking-wider text-silver-500">Missing</span>
            <FileWarning className="h-5 w-5 text-silver-400" />
          </div>
          <div className="mt-4">
            <span className="text-3xl font-bold">{stats.missing}</span>
            <p className="mt-1 text-xs text-silver-500">Required but not uploaded</p>
          </div>
        </div>

        {/* Blocked Assets */}
        <div className="rounded-xl border border-silver-200 dark:border-silver-900 bg-white dark:bg-brand-near p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium uppercase tracking-wider text-silver-500">Blocked Assets</span>
            <ShieldAlert className="h-5 w-5 text-red-500" />
          </div>
          <div className="mt-4">
            <span className="text-3xl font-bold">{stats.blocked}</span>
            <p className="mt-1 text-xs text-silver-500">Vehicles/Drivers prevented</p>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-silver-200 dark:border-silver-900 bg-white dark:bg-brand-near shadow-sm overflow-hidden">
        <div className="p-6 flex flex-row items-center justify-between border-b border-silver-200 dark:border-silver-900">
          <div>
            <h3 className="text-lg font-bold">Compliance Records</h3>
            <p className="text-sm text-silver-500">Overview of all tracked compliance records across the organisation.</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleExportCSV}
              className="inline-flex items-center gap-2 rounded-lg border border-silver-200 dark:border-silver-900 bg-white dark:bg-brand-near px-4 py-2 text-sm font-medium hover:bg-silver-100 dark:hover:bg-silver-900 transition"
            >
              Export CSV
            </button>
            <div className="w-48">
            <SearchableSelect 
              value={statusFilter} 
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="flex h-10 w-full rounded-md border border-silver-700 bg-transparent px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-silver-400 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:border-silver-800 dark:focus:ring-silver-400 dark:focus:ring-offset-brand-black"
            >
              <option value="ALL">All Statuses</option>
              <option value="VALID">Valid</option>
              <option value="EXPIRING_SOON">Expiring Soon</option>
              <option value="EXPIRED">Expired</option>
              <option value="MISSING">Missing</option>
              <option value="VERIFICATION_REQUIRED">Pending Verification</option>
              <option value="REJECTED">Rejected</option>
            </SearchableSelect>
          </div>
          </div>
        </div>
        <div className="p-0 overflow-x-auto">
          {recordsLoading ? (
            <div className="text-center py-8 text-silver-500">Loading records...</div>
          ) : (
            <table className="w-full caption-bottom text-sm">
              <thead className="[&_tr]:border-b border-silver-200 dark:border-silver-900">
                <tr className="border-b transition-colors hover:bg-silver-100/50 data-[state=selected]:bg-silver-100 dark:hover:bg-silver-900/50 dark:data-[state=selected]:bg-silver-900">
                  <th className="h-12 px-6 text-left align-middle font-medium text-silver-500">Entity</th>
                  <th className="h-12 px-6 text-left align-middle font-medium text-silver-500">Requirement</th>
                  <th className="h-12 px-6 text-left align-middle font-medium text-silver-500">Status</th>
                  <th className="h-12 px-6 text-left align-middle font-medium text-silver-500">Expiry Date</th>
                  <th className="h-12 px-6 text-left align-middle font-medium text-silver-500">Actions</th>
                </tr>
              </thead>
              <tbody className="[&_tr:last-child]:border-0">
                {recordsForView.length === 0 ? (
                  <tr className="border-b border-silver-200 dark:border-silver-900">
                    <td colSpan={5} className="p-6 text-center text-silver-500">
                      No compliance records found.
                    </td>
                  </tr>
                ) : (
                  recordsForView.map((record) => {
                    const req = reqMap.get(record.requirement_id);
                    const member = memberMap.get(`${record.entity_type}:${record.entity_id}`);
                    return (
                      <tr key={record.id} className="border-b border-silver-200 dark:border-silver-900 transition-colors hover:bg-silver-100/50 dark:hover:bg-silver-900/50">
                        <td className="p-6 align-middle">
                          <div className="font-medium">{member?.name || record.entity_type}</div>
                          {member && <div className="text-xs text-silver-500">{member.role} · {member.zolexora_id}</div>}
                          <div className="text-xs text-silver-500 font-mono">{record.entity_id.split('-')[0]}...</div>
                        </td>
                        <td className="p-6 align-middle">
                          <div className="font-medium">{req?.name || 'Unknown'}</div>
                          <div className="text-xs text-silver-500">{req?.category}</div>
                        </td>
                        <td className="p-6 align-middle">
                          <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-silver-400 focus:ring-offset-2 dark:focus:ring-offset-brand-black ${
                            record.status === 'VALID' ? 'border-transparent bg-emerald-500/15 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300' :
                            record.status === 'EXPIRING_SOON' ? 'border-transparent bg-amber-500/15 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300' :
                            record.status === 'VERIFICATION_REQUIRED' ? 'text-blue-500 bg-blue-500/10 dark:text-blue-400' :
                            'border-transparent bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400'
                          }`}>
                            {record.status.replace('_', ' ')}
                          </span>
                          {req?.blocking && record.status !== 'VALID' && record.status !== 'EXPIRING_SOON' && (
                            <span className="ml-2 inline-flex items-center rounded-full border-transparent bg-red-100 px-2.5 py-0.5 text-[10px] font-semibold text-red-800 dark:bg-red-900/30 dark:text-red-400">
                              BLOCKING
                            </span>
                          )}
                        </td>
                        <td className="p-6 align-middle">{record.expiry_date ? formatDate(record.expiry_date) : 'N/A'}</td>
                        <td className="p-6 align-middle">
                          <RowActionsMenu
                            align="left"
                            items={[
                              {
                                key: 'view-doc',
                                label: 'View Document',
                                icon: <Clock className="h-3.5 w-3.5" />,
                                hidden: !record.document_url,
                                href: record.document_url || undefined,
                                target: '_blank',
                                rel: 'noopener noreferrer',
                              },
                              {
                                key: 'approve',
                                label: 'Approve',
                                icon: <ShieldCheck className="h-3.5 w-3.5" />,
                                tone: 'emerald',
                                hidden: record.status !== 'VERIFICATION_REQUIRED',
                                onClick: () => verifyRecord.mutateAsync({ id: record.id, method: 'MANUAL', comments: 'Looks good' }),
                              },
                              {
                                key: 'reject',
                                label: 'Reject',
                                icon: <ShieldAlert className="h-3.5 w-3.5" />,
                                tone: 'rose',
                                hidden: record.status !== 'VERIFICATION_REQUIRED',
                                onClick: () => updateRecord.mutateAsync({ ...record, status: 'REJECTED', rejection_reason: 'Invalid document' }),
                              },
                            ]}
                            fallback={<span className="text-xs text-slate-500">—</span>}
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
