import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '../auth/useAuth';
import { listCentralMembers } from '../../lib/authServiceApi';
import { syncExistingFleetProfiles } from './syncFleetProfile';

/**
 * Runs once for the active business session and repairs local Fleet profiles
 * for central members created before automatic provisioning was introduced.
 */
export function FleetProfileBackfill() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  // `hasPermission` understands both legacy (`identity.users.manage`) and
  // namespaced (`fleetcores:identity_users:manage`) permission keys. The old direct
  // `hasAuthPermission` check only understood the former, so backfill silently
  // never ran for valid FleetCores administrators.
  const canProvisionAll = auth.isCommander || auth.hasPermission('identity', 'users', 'manage');
  const canCreateClients = auth.hasPermission('crm', 'clients', 'create');
  const canCreateDrivers = auth.hasPermission('fleet', 'drivers', 'create');
  const canCreateVendors = auth.hasPermission('crm', 'vendors', 'create');
  const canProvision = canProvisionAll || canCreateClients || canCreateDrivers || canCreateVendors;
  const orgId = auth.zolexoraOrgId;

  const { data: members = [] } = useQuery({
    queryKey: ['central-members', orgId],
    queryFn: () => listCentralMembers(orgId!),
    enabled: Boolean(orgId) && canProvision,
  });

  const membersToSync = useMemo(
    () => members.filter((member) => {
      if (canProvisionAll) return true;
      return member.roles.some((role) => {
        if (role.scope !== 'fleetcores') return false;
        const key = role.key.toLowerCase();
        return (key.includes('client') && canCreateClients)
          || (key.includes('driver') && canCreateDrivers)
          || (key.includes('vendor') && canCreateVendors);
      });
    }),
    [canCreateClients, canCreateDrivers, canCreateVendors, canProvisionAll, members],
  );

  useEffect(() => {
    if (!canProvision || !membersToSync.length) return;
    let active = true;
    void syncExistingFleetProfiles(membersToSync).then((summary) => {
      if (!active) return;
      if (summary.created > 0) {
        toast.success(`${summary.created} older Fleet profile${summary.created === 1 ? '' : 's'} provisioned automatically.`);
      }
      if (summary.skippedDrivers > 0) {
        toast.warning(`${summary.skippedDrivers} Driver profile${summary.skippedDrivers === 1 ? '' : 's'} still need a primary phone number.`);
      }
      if (summary.failed > 0) {
        toast.warning(`${summary.failed} Fleet profile sync${summary.failed === 1 ? '' : 's'} failed; retry after checking permissions.`);
      }
      if (summary.created > 0) {
        queryClient.invalidateQueries({ queryKey: ['vendors'] });
        queryClient.invalidateQueries({ queryKey: ['customers'] });
        queryClient.invalidateQueries({ queryKey: ['drivers'] });
      }
    });
    return () => {
      active = false;
    };
  }, [canProvision, membersToSync, queryClient]);

  return null;
}
