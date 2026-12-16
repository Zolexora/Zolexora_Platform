import { apiClient, fetchAllPages } from '../../lib/api';
import type { CentralMember } from '../../lib/authServiceApi';

type ProfileRole = 'client' | 'driver' | 'vendor';

interface ProfileInput {
  roleKey: string;
  zolexoraId: string;
  legalName?: string | null;
  email?: string | null;
  phone?: string | null;
  alternatePhone?: string | null;
  licenseNumber?: string;
}

interface LocalProfile {
  id: string;
  zolexora_id?: string;
}

export type FleetProfileSyncResult =
  | { status: 'created' | 'existing'; role: ProfileRole; id: string }
  | { status: 'skipped'; role: ProfileRole; reason: string };

export interface FleetProfileBackfillSummary {
  created: number;
  existing: number;
  skipped: number;
  failed: number;
  skippedDrivers: number;
}

const profileBackfillInFlight = new Map<string, Promise<FleetProfileSyncResult | null>>();

function roleFromKey(roleKey: string): ProfileRole | null {
  const key = roleKey.trim().toLowerCase();
  if (key.includes('client')) return 'client';
  if (key.includes('driver')) return 'driver';
  if (key.includes('vendor')) return 'vendor';
  return null;
}

function normalizedId(value: string): string {
  const trimmed = value.trim();
  return trimmed.includes('@') ? trimmed.toLowerCase() : trimmed.toUpperCase();
}

/**
 * Creates the local FleetCores profile that operational screens need after a
 * central Members & Logins account is created. Existing rows are reused so the
 * operation is safe to retry.
 */
export async function syncFleetProfile(input: ProfileInput): Promise<FleetProfileSyncResult | null> {
  const role = roleFromKey(input.roleKey);
  if (!role) return null;

  const zolexoraId = normalizedId(input.zolexoraId);
  const search = encodeURIComponent(input.zolexoraId.trim());

  if (role === 'driver' && !input.phone?.trim()) {
    return {
      status: 'skipped',
      role,
      reason: 'Driver profile needs a primary phone number before it can be used for duties.',
    };
  }

  const endpoint = role === 'client' ? '/api/v1/crm/clients' : `/api/v1/${role}s`;
  const existing = role === 'client'
    ? await fetchAllPages<LocalProfile>(`${endpoint}?search=${search}`, 500)
    : await apiClient<LocalProfile[]>(`${endpoint}?search=${search}`);
  const match = existing.find((profile) => profile.zolexora_id && normalizedId(profile.zolexora_id) === zolexoraId);
  if (match) return { status: 'existing', role, id: match.id };

  const name = input.legalName?.trim() || input.zolexoraId.trim();
  const common = {
    zolexora_id: input.zolexoraId.trim(),
    name,
    email: input.email?.trim() || undefined,
    phone: input.phone?.trim() || undefined,
  };

  const payload = role === 'vendor'
    ? { ...common, vendor_type: 'FLEET_SUPPLIER', contact_person: name, is_zolexora_user: false }
    : role === 'client'
      ? { ...common, is_zolexora_user: false }
      : {
          zolexora_id: input.zolexoraId.trim(),
          full_name: name,
          phone: input.phone?.trim() || '',
          alternate_phone: input.alternatePhone?.trim() || undefined,
          email: input.email?.trim() || undefined,
          license_number: input.licenseNumber?.trim().toUpperCase().replace(/\s+/g, '') || undefined,
          license_type: 'HMV',
        };

  const created = await apiClient<LocalProfile>(endpoint, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return { status: 'created', role, id: created.id };
}

function memberRole(member: CentralMember): ProfileRole | null {
  const role = member.roles.find((candidate) => candidate.scope === 'fleetcores');
  if (!role) return null;
  return roleFromKey(role.key);
}

/**
 * Idempotently provisions profiles for older central members. Driver licenses
 * are optional at this stage and can be captured later in Compliance.
 */
export async function syncExistingFleetProfiles(members: CentralMember[]): Promise<FleetProfileBackfillSummary> {
  const summary: FleetProfileBackfillSummary = { created: 0, existing: 0, skipped: 0, failed: 0, skippedDrivers: 0 };
  const tasks = members.flatMap((member) => {
    const role = memberRole(member);
    if (!role) return [];
    const key = `${member.id}:${role}`;
    let task = profileBackfillInFlight.get(key);
    if (!task) {
      task = syncFleetProfile({
        roleKey: role,
        zolexoraId: member.zolexora_id,
        legalName: member.legal_name || member.display_name,
        email: member.email,
        phone: member.phone_number,
        alternatePhone: member.alt_phone,
      }).finally(() => profileBackfillInFlight.delete(key));
      profileBackfillInFlight.set(key, task);
    }
    return [task];
  });

  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === 'rejected') {
      summary.failed += 1;
      continue;
    }
    if (!result.value) continue;
    if (result.value.status === 'created') summary.created += 1;
    else if (result.value.status === 'existing') summary.existing += 1;
    else {
      summary.skipped += 1;
      if (result.value.role === 'driver') summary.skippedDrivers += 1;
    }
  }
  return summary;
}
