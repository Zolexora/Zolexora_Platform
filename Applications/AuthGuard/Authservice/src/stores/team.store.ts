import { generatePartnerZolexoraId, normalizeZolexoraOrgId } from "@zolexora/utils";
import { Db } from "../db.js";
import { AccessInput, RoleRow } from "../rbac/engine.js";

export type Address = Record<string, string | null>;

export interface OrgRow {
  id: string;
  zolexora_org_id: string;
  name: string;
  status: "active" | "suspended" | "deactivated" | "pending";
  legal_name: string | null;
  trade_name: string | null;
  pan_holder_type: string | null;
  business_kind: string | null;
  pan_encrypted: string | null;
  pan_last4: string | null;
  pan_hash: string | null;
  email: string | null;
  phone: string | null;
  address: Address | null;
  logo_url: string | null;
  activity_primary: string | null;
  activity_others: string[];
  official_activities: string[];
  mfa_policy: "off" | "optional" | "required";
  created_at: Date;
}

export interface MemberRow {
  id: string;
  organization_id: string;
  product_scope: string;
  zolexora_id: string;
  email: string | null;
  phone_number: string | null;
  alt_phone: string | null;
  display_name: string;
  legal_name: string | null;
  status: "active" | "suspended" | "deactivated" | "pending";
}

export interface MemberListItem extends MemberRow {
  roles: { scope: string; role_id: string; key: string; name: string; built_in: boolean }[];
  overrides: { permission_key: string; effect: "grant" | "block" }[];
}

const ORG_COLS = `
  id, zolexora_id AS zolexora_org_id, COALESCE(NULLIF(trade_name, ''), NULLIF(legal_name, ''), display_name) AS name,
  status, legal_name, trade_name, pan_holder_type, business_kind, pan_encrypted, pan_last4, pan_hash,
  email, phone_number AS phone, address, logo_url, activity_primary, activity_others, official_activities,
  mfa_policy, created_at
`;

const MEMBER_COLS = `
  id, parent_org_id AS organization_id, product_scope, zolexora_id, email, phone_number, alt_phone,
  display_name, legal_name, status
`;

const ROLE_SELECT = `r.id, r.scope, r.key, r.name, r.built_in, r.disabled,
  COALESCE((SELECT json_agg(json_build_object('permission_key', rp.permission_key, 'effect', rp.effect) ORDER BY rp.permission_key)
            FROM zolexora_role_permissions rp WHERE rp.role_id = r.id), '[]'::json) AS rules`;

export const ORG_EDITABLE = [
  "legal_name",
  "trade_name",
  "email",
  "phone",
  "address",
  "logo_url",
  "activity_primary",
  "activity_others",
] as const;

export type OrgPatch = Partial<
  Pick<OrgRow, (typeof ORG_EDITABLE)[number] | "official_activities" | "mfa_policy" | "status" | "pan_holder_type" | "business_kind" | "pan_encrypted" | "pan_last4" | "pan_hash">
>;

const JSON_COLS = new Set(["address", "activity_others", "official_activities"]);
const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

/** Unified Team, Org Profile, Scoped Members & RBAC Store backed by `zolexora_accounts`. */
export class TeamStore {
  constructor(private readonly db: Db) {}

  with(tx: Db): TeamStore {
    return new TeamStore(tx);
  }

  // ── Organisations (`account_type = 'organisation'`) ────────────────────────
  async getOrg(zxOrgId: string): Promise<OrgRow | null> {
    let id: string;
    try {
      id = normalizeZolexoraOrgId(zxOrgId);
    } catch {
      return null;
    }
    return (
      await this.db.query<OrgRow>(
        `SELECT ${ORG_COLS} FROM zolexora_accounts WHERE account_type = 'organisation' AND lower(zolexora_id) = lower($1)`,
        [id],
      )
    ).rows[0] ?? null;
  }

  async getOrgById(id: string): Promise<OrgRow | null> {
    return (
      await this.db.query<OrgRow>(
        `SELECT ${ORG_COLS} FROM zolexora_accounts WHERE account_type = 'organisation' AND id::text = $1`,
        [id],
      )
    ).rows[0] ?? null;
  }

  async countOrgsWithPan(panHash: string, excludeOrgId?: string): Promise<number> {
    const r = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM zolexora_accounts
       WHERE account_type = 'organisation' AND pan_hash = $1 AND status <> 'deactivated'
         AND ($2::uuid IS NULL OR id <> $2)`,
      [panHash, excludeOrgId ?? null],
    );
    return r.rows[0].n;
  }

  async updateOrg(orgId: string, patch: OrgPatch): Promise<OrgRow> {
    const sets: string[] = [];
    const vals: unknown[] = [orgId];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      const col = k === "phone" ? "phone_number" : k;
      vals.push(JSON_COLS.has(k) ? json(v) : v);
      sets.push(`${col} = $${vals.length}${JSON_COLS.has(k) ? "::jsonb" : ""}`);
    }
    if (!sets.length) return (await this.getOrgById(orgId))!;
    if (patch.trade_name !== undefined || patch.legal_name !== undefined) {
      const nextTrade = patch.trade_name ?? null;
      const nextLegal = patch.legal_name ?? null;
      const disp = nextTrade || nextLegal;
      if (disp) {
        vals.push(disp);
        sets.push(`display_name = $${vals.length}`);
      }
    }
    return (
      await this.db.query<OrgRow>(
        `UPDATE zolexora_accounts SET ${sets.join(", ")} WHERE id = $1 AND account_type = 'organisation' RETURNING ${ORG_COLS}`,
        vals,
      )
    ).rows[0];
  }

  async isZolexoraIdTaken(candidate: string): Promise<boolean> {
    const r = await this.db.query<{ taken: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM zolexora_accounts WHERE lower(zolexora_id) = lower($1)) AS taken`,
      [candidate.trim()],
    );
    return r.rows[0]?.taken === true;
  }

  /**
   * Reserves an external client/vendor/service_provider Zolexora handle
   * (c/v/sp<8-digits>@zolexora.com) as a scoped 'member' account.
   */
  async reservePartnerZolexoraId(
    kind: "client" | "vendor" | "service_provider",
    ownerOrgId: string,
    productScope = "fleetcores",
    displayName?: string,
  ): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generatePartnerZolexoraId(kind);
      if (await this.isZolexoraIdTaken(candidate)) continue;
      try {
        await this.db.query(
          `INSERT INTO zolexora_accounts
             (account_type, zolexora_id, email, display_name, legal_name, password_hash, parent_org_id, product_scope, status)
           VALUES ('member', $1, $1, $2, $2, '!external!partner', $3, $4, 'active')`,
          [candidate, displayName?.trim() || candidate, ownerOrgId, productScope],
        );
        return candidate;
      } catch (err: any) {
        if (err?.code === "23505") continue;
        throw err;
      }
    }
    throw new Error("Failed to reserve unique partner Zolexora ID after 10 attempts.");
  }

  async listActivityGroups(includeHidden = false) {
    return (
      await this.db.query<{ key: string; label: string; hidden: boolean; sort_order: number }>(
        `SELECT key, label, hidden, sort_order FROM zolexora_activity_groups WHERE $1 OR NOT hidden ORDER BY sort_order, key`,
        [includeHidden],
      )
    ).rows;
  }

  async saveActivityGroup(g: { key: string; label: string; hidden: boolean; sort_order: number }) {
    return (
      await this.db.query(
        `INSERT INTO zolexora_activity_groups (key, label, hidden, sort_order) VALUES ($1, $2, $3, $4)
         ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, hidden = EXCLUDED.hidden, sort_order = EXCLUDED.sort_order
         RETURNING key, label, hidden, sort_order`,
        [g.key, g.label, g.hidden, g.sort_order],
      )
    ).rows[0];
  }

  // ── Scoped Members (`account_type = 'member'`) ────────────────────────────
  async getMember(memberId: string): Promise<MemberRow | null> {
    return (
      await this.db.query<MemberRow>(
        `SELECT ${MEMBER_COLS} FROM zolexora_accounts WHERE account_type = 'member' AND id::text = $1`,
        [memberId],
      )
    ).rows[0] ?? null;
  }

  async listMembers(orgId: string, productScope?: string): Promise<MemberListItem[]> {
    return (
      await this.db.query<MemberListItem>(
        `SELECT ${MEMBER_COLS},
                COALESCE((SELECT json_agg(json_build_object('scope', mr.scope, 'role_id', r.id, 'key', r.key, 'name', r.name, 'built_in', r.built_in))
                          FROM zolexora_member_roles mr JOIN zolexora_roles r ON r.id = mr.role_id WHERE mr.member_id = zolexora_accounts.id), '[]'::json) AS roles,
                COALESCE((SELECT json_agg(json_build_object('permission_key', o.permission_key, 'effect', o.effect))
                          FROM zolexora_member_overrides o WHERE o.member_id = zolexora_accounts.id), '[]'::json) AS overrides
         FROM zolexora_accounts
         WHERE account_type = 'member' AND parent_org_id = $1 AND ($2::text IS NULL OR product_scope = $2)
         ORDER BY created_at`,
        [orgId, productScope ?? null],
      )
    ).rows;
  }

  async createMember(
    data: {
      parent_org_id: string;
      product_scope: string;
      zolexora_id: string;
      email: string | null;
      phone_number: string | null;
      alt_phone: string | null;
      display_name: string;
      legal_name: string | null;
      password_hash: string;
      created_by: string | null;
    },
    db: Db = this.db,
  ): Promise<MemberRow> {
    return (
      await db.query<MemberRow>(
        `INSERT INTO zolexora_accounts
           (account_type, zolexora_id, email, phone_number, alt_phone, display_name, legal_name,
            password_hash, parent_org_id, product_scope, created_by, status)
         VALUES ('member', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active')
         RETURNING ${MEMBER_COLS}`,
        [
          data.zolexora_id.toLowerCase().trim(),
          data.email?.toLowerCase().trim() ?? null,
          data.phone_number ?? null,
          data.alt_phone ?? null,
          data.display_name,
          data.legal_name,
          data.password_hash,
          data.parent_org_id,
          data.product_scope,
          data.created_by,
        ],
      )
    ).rows[0];
  }

  async updateMemberProfile(
    memberId: string,
    patch: { display_name?: string; legal_name?: string | null; email?: string | null; phone_number?: string | null; alt_phone?: string | null },
  ): Promise<void> {
    const sets: string[] = [];
    const vals: unknown[] = [memberId];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (!sets.length) return;
    await this.db.query(`UPDATE zolexora_accounts SET ${sets.join(", ")} WHERE id = $1 AND account_type = 'member'`, vals);
  }

  async setMemberStatus(memberId: string, status: "active" | "suspended"): Promise<void> {
    await this.db.query("UPDATE zolexora_accounts SET status = $2 WHERE id = $1 AND account_type = 'member'", [memberId, status]);
  }

  async deleteMember(memberId: string): Promise<void> {
    await this.db.query("DELETE FROM zolexora_accounts WHERE id = $1 AND account_type = 'member'", [memberId]);
  }

  /** Everything the RBAC engine needs to compute one member's access. */
  async loadAccessInput(memberId: string, catalog: Set<string>): Promise<{ input: AccessInput; member: MemberRow; org: OrgRow } | null> {
    const member = await this.getMember(memberId);
    if (!member) return null;
    const org = (await this.getOrgById(member.organization_id))!;
    const roles = (
      await this.db.query<RoleRow & { member_scope: string }>(
        `SELECT mr.scope AS member_scope, ${ROLE_SELECT}
         FROM zolexora_member_roles mr JOIN zolexora_roles r ON r.id = mr.role_id WHERE mr.member_id = $1`,
        [memberId],
      )
    ).rows;
    const overrides = (
      await this.db.query<{ permission_key: string; effect: "grant" | "block" }>(
        "SELECT permission_key, effect FROM zolexora_member_overrides WHERE member_id = $1",
        [memberId],
      )
    ).rows;
    const mfa = await this.db.query(
      "SELECT 1 FROM zolexora_mfa_factors WHERE confirmed_at IS NOT NULL AND account_id = $1",
      [memberId],
    );
    return {
      member,
      org,
      input: {
        memberActive: member.status === "active",
        orgActive: org.status === "active",
        orgRole: roles.find((r) => r.member_scope === "org") ?? null,
        productRoles: roles.filter((r) => r.member_scope !== "org"),
        overrides,
        catalog,
        mfaPolicy: org.mfa_policy,
        mfaEnrolled: mfa.rows.length > 0,
      },
    };
  }

  async getMemberRole(memberId: string, scope: string): Promise<RoleRow | null> {
    return (
      await this.db.query<RoleRow>(
        `SELECT ${ROLE_SELECT} FROM zolexora_member_roles mr JOIN zolexora_roles r ON r.id = mr.role_id
         WHERE mr.member_id = $1 AND mr.scope = $2`,
        [memberId, scope],
      )
    ).rows[0] ?? null;
  }

  async setMemberRole(memberId: string, scope: string, roleId: string | null, db: Db = this.db): Promise<void> {
    if (roleId === null) {
      await db.query("DELETE FROM zolexora_member_roles WHERE member_id = $1 AND scope = $2", [memberId, scope]);
      return;
    }
    await db.query(
      `INSERT INTO zolexora_member_roles (member_id, scope, role_id) VALUES ($1, $2, $3)
       ON CONFLICT (member_id, scope) DO UPDATE SET role_id = EXCLUDED.role_id`,
      [memberId, scope, roleId],
    );
  }

  async setOverride(
    memberId: string,
    permissionKey: string,
    effect: "grant" | "block" | null,
    by: string | null,
    db: Db = this.db,
  ): Promise<void> {
    if (effect === null) {
      await db.query("DELETE FROM zolexora_member_overrides WHERE member_id = $1 AND permission_key = $2", [memberId, permissionKey]);
      return;
    }
    await db.query(
      `INSERT INTO zolexora_member_overrides (member_id, permission_key, effect, granted_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (member_id, permission_key) DO UPDATE SET effect = EXCLUDED.effect, granted_by = EXCLUDED.granted_by, created_at = now()`,
      [memberId, permissionKey, effect, by],
    );
  }

  // ── Roles ─────────────────────────────────────────────────────────────────
  async listRoles(orgId: string) {
    return (
      await this.db.query<RoleRow & { members: number }>(
        `SELECT ${ROLE_SELECT}, (SELECT count(*)::int FROM zolexora_member_roles mr WHERE mr.role_id = r.id) AS members
         FROM zolexora_roles r WHERE r.organization_id = $1
         ORDER BY r.scope <> 'org', r.scope, r.built_in DESC, r.name`,
        [orgId],
      )
    ).rows;
  }

  async getRole(orgId: string, roleId: string): Promise<RoleRow | null> {
    return (
      await this.db.query<RoleRow>(
        `SELECT ${ROLE_SELECT} FROM zolexora_roles r WHERE r.organization_id = $1 AND r.id::text = $2`,
        [orgId, roleId],
      )
    ).rows[0] ?? null;
  }

  async getBuiltInRole(orgId: string, key: string): Promise<RoleRow> {
    return (
      await this.db.query<RoleRow>(
        `SELECT ${ROLE_SELECT} FROM zolexora_roles r WHERE r.organization_id = $1 AND r.scope = 'org' AND r.key = $2 AND r.built_in`,
        [orgId, key],
      )
    ).rows[0];
  }

  async createRole(orgId: string, scope: string, key: string, name: string, grants: string[], by: string | null): Promise<RoleRow> {
    return this.db.tx(async (tx) => {
      const role = (
        await tx.query<{ id: string }>(
          `INSERT INTO zolexora_roles (organization_id, scope, key, name, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [orgId, scope, key, name, by],
        )
      ).rows[0];
      await this.replaceRules(tx, role.id, grants, "grant");
      return (await this.getRoleTx(tx, orgId, role.id))!;
    });
  }

  async updateRole(orgId: string, roleId: string, patch: { name?: string; rules?: string[]; effect: "grant" | "block"; disabled?: boolean }) {
    return this.db.tx(async (tx) => {
      if (patch.name !== undefined || patch.disabled !== undefined) {
        await tx.query(
          "UPDATE zolexora_roles SET name = COALESCE($3, name), disabled = COALESCE($4, disabled) WHERE organization_id = $1 AND id = $2",
          [orgId, roleId, patch.name ?? null, patch.disabled ?? null],
        );
      }
      if (patch.rules) await this.replaceRules(tx, roleId, patch.rules, patch.effect);
      return (await this.getRoleTx(tx, orgId, roleId))!;
    });
  }

  async moveRoleMembers(fromRoleId: string, toRoleId: string | null, db: Db = this.db): Promise<number> {
    const r = toRoleId
      ? await db.query("UPDATE zolexora_member_roles SET role_id = $2 WHERE role_id = $1", [fromRoleId, toRoleId])
      : await db.query("DELETE FROM zolexora_member_roles WHERE role_id = $1", [fromRoleId]);
    return r.rowCount;
  }

  async deleteRole(orgId: string, roleId: string, moveTo: string | null): Promise<void> {
    await this.db.tx(async (tx) => {
      await this.moveRoleMembers(roleId, moveTo, tx);
      await tx.query("DELETE FROM zolexora_roles WHERE organization_id = $1 AND id = $2 AND NOT built_in", [orgId, roleId]);
    });
  }

  private async replaceRules(tx: Db, roleId: string, keys: string[], effect: "grant" | "block") {
    await tx.query("DELETE FROM zolexora_role_permissions WHERE role_id = $1", [roleId]);
    for (const k of new Set(keys)) {
      await tx.query("INSERT INTO zolexora_role_permissions (role_id, permission_key, effect) VALUES ($1, $2, $3)", [roleId, k, effect]);
    }
  }

  private async getRoleTx(tx: Db, orgId: string, roleId: string) {
    return (
      await tx.query<RoleRow>(`SELECT ${ROLE_SELECT} FROM zolexora_roles r WHERE r.organization_id = $1 AND r.id = $2`, [orgId, roleId])
    ).rows[0];
  }

  get database(): Db {
    return this.db;
  }
}
