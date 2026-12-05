import { useQuery } from '@tanstack/react-query';
import { listCentralMembers, type CentralMember } from '@/lib/authServiceApi';
import { useAuth } from '@/features/auth/useAuth';

export type ComplianceRoleKey = 'driver' | 'vendor' | 'client';

export interface ComplianceEntityIdentity {
  zolexora_id?: string | null;
  email?: string | null;
  phone?: string | null;
}

function normalizeIdentity(value?: string | null): string {
  return (value || '').trim().toLowerCase();
}

function normalizePhone(value?: string | null): string {
  const digits = (value || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/**
 * Central members and Fleet profiles are two records for the same person.
 * Match on the stable public ID first, then verified contact fields for older
 * profiles that were created before the public ID was copied over.
 */
export function matchesComplianceMember(
  member: CentralMember,
  entity: ComplianceEntityIdentity,
): boolean {
  const memberId = normalizeIdentity(member.zolexora_id);
  const entityId = normalizeIdentity(entity.zolexora_id);
  if (memberId && entityId && memberId === entityId) return true;

  const memberEmail = normalizeIdentity(member.email);
  const entityEmail = normalizeIdentity(entity.email);
  if (memberEmail && entityEmail && memberEmail === entityEmail) return true;

  const memberPhone = normalizePhone(member.phone_number);
  const entityPhone = normalizePhone(entity.phone);
  return Boolean(memberPhone && entityPhone && memberPhone === entityPhone);
}

export function useComplianceRoleMembers(roleKey: ComplianceRoleKey, enabled = true) {
  const auth = useAuth();
  const query = useQuery({
    queryKey: ['compliance', 'role-members', auth.zolexoraOrgId, roleKey],
    queryFn: () => listCentralMembers(auth.zolexoraOrgId!).catch(() => []),
    enabled: enabled && !!auth.zolexoraOrgId,
  });

  return {
    ...query,
    data: (query.data || []).filter((member) =>
      member.roles.some((role) => role.scope === 'fleetcores' && role.key.toLowerCase() === roleKey),
    ),
  };
}

export function complianceMemberName(member: CentralMember): string {
  return member.legal_name || member.display_name || member.email || member.phone_number || member.zolexora_id;
}

function escapeCsv(value: string | null | undefined): string {
  const text = value ?? '';
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function downloadComplianceRoleMembersCSV(members: CentralMember[], filename: string): void {
  const lines = [
    ['Name', 'Zolexora ID', 'Phone', 'Alternate Phone', 'Email', 'Status', 'Role'],
    ...members.map((member) => [
      complianceMemberName(member),
      member.zolexora_id,
      member.phone_number,
      member.alt_phone,
      member.email,
      member.status,
      member.roles.find((role) => role.scope === 'fleetcores')?.name || '',
    ]),
  ].map((row) => row.map(escapeCsv).join(','));

  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export type { CentralMember };
