import { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  formatZolexoraHandle,
  generateZolexoraHandle,
  isPublicWebmailDomain,
  isReservedZolexoraHandle,
  isValidZolexoraOrgId,
  normalizeZolexoraOrgId,
} from "@zolexora/utils";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { MFA_GATED, OWNER_ONLY, PRODUCT_KEY_RE, RESERVED_SCOPES, BUILT_IN_GRANTS, BuiltInOrgRole, isCommonPermission, isOrgPermission, isPermissionKey, permissionPrefix } from "../../rbac/permissions.js";
import { RoleRow } from "../../rbac/engine.js";
import { MemberRow } from "../../stores/team.store.js";
import { hashNewPassword } from "../auth/request.js";
import {
  Actor,
  actorFor,
  assertHolds,
  audit,
  badRequest,
  BusinessDeps,
  conflict,
  denied,
  need,
  notFound,
  parse,
  rolePermissions,
} from "./context.js";

const id = z.string().uuid();
const productScope = z.string().regex(PRODUCT_KEY_RE).refine((s) => !RESERVED_SCOPES.includes(s), "not a product");
const isOwnerRole = (r: RoleRow | null) => !!r && r.built_in && r.key === "owner";
const isMemberRole = (r: RoleRow | null) => !!r && r.built_in && r.key === "member";
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);

export async function teamRoutes(app: FastifyInstance, d: BusinessDeps) {
  const authenticate = createAuthMiddleware({ tokenService: d.tokens, repo: d.repo });
  const pre = { preHandler: [authenticate] };
  type P<T extends object = object> = { Params: { org: string } & T };

  const target = async (actor: Actor, memberId: string): Promise<{ m: MemberRow; orgRole: RoleRow | null }> => {
    const m = memberId === "me" && actor.accountId ? await d.team.getMember(actor.accountId) : await d.team.getMember(memberId);
    if (!m || m.organization_id !== actor.org.id) throw notFound("Member not found.");
    return { m, orgRole: await d.team.getMemberRole(m.id, "org") };
  };
  const notSelf = (actor: Actor, m: MemberRow) => {
    if (actor.accountId === m.id) throw denied("You can't change your own role or permissions.");
  };
  const protectOwner = (actor: Actor, orgRole: RoleRow | null) => {
    if (isOwnerRole(orgRole) && !actor.access.isOwner && !actor.isPlatformAdmin) throw denied("Only an owner can change an owner.");
  };
  const membersOnlyUnlessManager = (actor: Actor, orgRole: RoleRow | null) => {
    if (!actor.access.permissions.has("org:team:manage") && !isMemberRole(orgRole)) throw denied("You can do this for members only.");
  };
  const notOwnRole = async (actor: Actor, role: RoleRow) => {
    if (actor.accountId && (await d.team.getMemberRole(actor.accountId, role.scope))?.id === role.id) {
      throw denied("You can't edit a role you hold yourself.");
    }
  };
  const orgRoleOr404 = async (actor: Actor, roleId: string, scope?: string) => {
    const r = await d.team.getRole(actor.org.id, roleId);
    if (!r || (scope && r.scope !== scope)) throw notFound("Role not found.");
    return r;
  };

  const validateRoleKeys = async (actor: Actor, scope: string, keys: string[]) => {
    const live = scope === "org" ? null : await d.catalog.liveKeys(scope);
    for (const k of keys) {
      if (!isPermissionKey(k)) throw badRequest(`Not a permission key: ${k}`);
      if (scope === "org") {
        if (!isOrgPermission(k) && !isCommonPermission(k)) throw badRequest(`${k} can't be in a business role.`);
        if (OWNER_ONLY.includes(k)) throw badRequest(`${k} stays with owners only.`);
        if (k === MFA_GATED && actor.org.mfa_policy !== "required") {
          throw badRequest(`${k} can go to a custom role only when the business requires MFA (security settings).`);
        }
      } else if (!isCommonPermission(k) && !(permissionPrefix(k) === scope && live!.has(k))) {
        throw badRequest(`${k} is not a ${scope} permission.`);
      }
    }
    assertHolds(actor, keys);
  };

  // ── Scoped Members ────────────────────────────────────────────────────────
  app.get<P>("/api/v1/organizations/:org/members", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:team:view");
    const scope = typeof (req.query as any)?.product === "string" ? String((req.query as any).product) : undefined;
    return { success: true, members: await d.team.listMembers(actor.org.id, scope) };
  });

  app.get<P<{ member: string }>>("/api/v1/organizations/:org/members/:member/access", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    const { m } = await target(actor, req.params.member);
    if (m.id !== actor.accountId) need(actor, "org:team:view");
    const a = (await d.sessions.resolveAccess(m.id, m.product_scope, true))!;
    return {
      success: true,
      member_id: m.id,
      product_scope: m.product_scope,
      role: a.orgRoleKey,
      is_owner: a.isOwner,
      permissions: [...a.permissions].sort(),
      explain: a.explain,
      mfa_setup_required: a.mfaSetupRequired,
    };
  });

  /** Create a scoped member (e.g. Denebpollux creates a Driver locked to FleetCores) inside `zolexora_accounts`. */
  const createScopedMember = async (actor: Actor, req: FastifyRequest, rawBody: unknown) => {
    need(actor, "org:team:invite");
    const e164 = z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/, "E.164, e.g. +919876543210");
    const b = parse(
      z.object({
        org_id: z.string().optional(),
        product_scope: z.string().regex(PRODUCT_KEY_RE).optional(),
        zolexora_id: z.string().trim().min(3).max(64).optional(),
        legal_name: z.string().trim().min(1).max(160).optional(),
        display_name: z.string().trim().min(1).max(160).optional(),
        email: z.string().trim().toLowerCase().email().max(254).optional(),
        phone_number: e164.optional(),
        alt_phone: e164.optional(),
        password: z.unknown(),
        role: z.enum(["owner", "admin", "manager", "member"]).optional(),
        org_role_id: id.optional(),
        product_roles: z.record(productScope, id).optional(),
        overrides: z.array(z.object({ permission: z.string(), effect: z.enum(["grant", "block"]) }).strict()).max(100).optional(),
      }).strict(),
      rawBody,
    );

    if (!b.email && !b.phone_number) throw badRequest("Give an email or a phone number.");

    const productKeys = Object.keys(b.product_roles ?? {});
    const inferredScope =
      b.product_scope ??
      productKeys[0] ??
      (req.user?.product && req.user.product !== "myaccount" ? req.user.product : "fleetcores");

    const orgRole = b.org_role_id
      ? await orgRoleOr404(actor, b.org_role_id, "org")
      : await d.team.getBuiltInRole(actor.org.id, b.role ?? "member");
    if (isOwnerRole(orgRole)) {
      throw badRequest("Members cannot be created with the owner role.", "AUTH_OWNER_NEEDS_ZOLEXORA_ACCOUNT");
    }
    if (orgRole.disabled) throw badRequest("That role is disabled.");
    membersOnlyUnlessManager(actor, orgRole);
    assertHolds(actor, rolePermissions(orgRole));

    for (const [product, roleId] of Object.entries(b.product_roles ?? {})) {
      if (inferredScope !== "org" && product !== inferredScope) {
        throw badRequest(`Cannot assign ${product} roles to a member scoped to ${inferredScope}.`, "AUTH_PRODUCT_SCOPE_MISMATCH");
      }
      const r = await orgRoleOr404(actor, roleId, product);
      if (r.disabled) throw badRequest(`Role ${r.name} is disabled.`);
      assertHolds(actor, rolePermissions(r));
    }

    // Drivers/Clients/Vendors may use personal emails; corporate staff block public webmail unless org allows or partner role.
    const PARTNER_ROLE_KEYS = new Set(["client", "driver", "vendor"]);
    let isPartnerRole = PARTNER_ROLE_KEYS.has(orgRole.key.toLowerCase()) || PARTNER_ROLE_KEYS.has(orgRole.name.toLowerCase());
    if (!isPartnerRole && b.product_roles) {
      for (const [product, roleId] of Object.entries(b.product_roles)) {
        const pr = await orgRoleOr404(actor, roleId, product);
        if (PARTNER_ROLE_KEYS.has(pr.key.toLowerCase()) || PARTNER_ROLE_KEYS.has(pr.name.toLowerCase())) {
          isPartnerRole = true;
          break;
        }
      }
    }
    if (b.email && !isPartnerRole && isPublicWebmailDomain(b.email)) {
      throw badRequest("Public email domains like gmail.com are not permitted for corporate staff.", "AUTH_WEBMAIL_DOMAIN_FORBIDDEN");
    }

    // Check global identifier conflicts in zolexora_accounts
    if (b.email && (await d.repo.getAccountByEmail(b.email))) {
      throw conflict("This email is already registered on Zolexora.", "AUTH_EMPLOYEE_EXISTS");
    }
    if (b.phone_number && (await d.repo.getAccountByPhone(b.phone_number))) {
      throw conflict("This phone number is already registered on Zolexora.", "AUTH_EMPLOYEE_EXISTS");
    }

    let zxHandle: string;
    if (b.zolexora_id) {
      try {
        zxHandle = formatZolexoraHandle(b.zolexora_id);
      } catch (e: any) {
        throw badRequest(e?.message || "Invalid Zolexora ID format.", "AUTH_INVALID_ID_FORMAT");
      }
      if (isReservedZolexoraHandle(zxHandle)) throw badRequest("That Zolexora ID is reserved.", "AUTH_ZOLEXORA_ID_RESERVED");
      if (await d.team.isZolexoraIdTaken(zxHandle)) throw conflict("This Zolexora ID is already taken.", "AUTH_ZOLEXORA_ID_TAKEN");
    } else {
      zxHandle = generateZolexoraHandle("e");
    }

    const overrides = b.overrides ?? [];
    if (overrides.length > 0) {
      need(actor, "org:access:override");
      for (const ov of overrides) {
        const k = ov.permission;
        const known =
          isOrgPermission(k) ||
          isCommonPermission(k) ||
          (isPermissionKey(k) && (await d.catalog.liveKeys(permissionPrefix(k))).has(k));
        if (!known) throw badRequest(`Unknown permission: ${k}`);
        if (ov.effect === "grant" && (OWNER_ONLY.includes(k) || k === MFA_GATED)) throw badRequest(`${k} can't be given individually.`);
        assertHolds(actor, [k]);
      }
    }

    const hash = await hashNewPassword(b.password);
    if (await d.pwned.isPwned(b.password as string)) {
      throw badRequest("This password has appeared in a data breach. Choose a different one.", "AUTH_PASSWORD_PWNED");
    }

    const nameLabel = b.display_name || b.legal_name || b.email?.split("@")[0] || zxHandle.split("@")[0];
    const created = await d.repo.authDb.tx(async (tx) => {
      const m = await d.team.createMember(
        {
          parent_org_id: actor.org.id,
          product_scope: inferredScope,
          zolexora_id: zxHandle,
          email: b.email ?? null,
          phone_number: b.phone_number ?? null,
          alt_phone: b.alt_phone ?? null,
          display_name: nameLabel,
          legal_name: b.legal_name ?? nameLabel,
          password_hash: hash,
          created_by: actor.accountId,
        },
        tx,
      );
      const t = d.team.with(tx);
      await t.setMemberRole(m.id, "org", orgRole.id, tx);
      for (const [product, roleId] of Object.entries(b.product_roles ?? {})) {
        await t.setMemberRole(m.id, product, roleId, tx);
      }
      for (const ov of overrides) {
        await t.setOverride(m.id, ov.permission, ov.effect, actor.accountId, tx);
      }
      return m;
    });

    await audit(d, req, actor.id, "member.created", created.id, {
      product_scope: inferredScope,
      org_role: orgRole.key,
      overrides: overrides.length,
    });

    return {
      success: true,
      member_id: created.id,
      product_scope: created.product_scope,
      member: created,
      employee: {
        zolexora_id: created.zolexora_id,
        legal_name: created.legal_name,
        display_name: created.display_name,
        email: created.email,
        phone_number: created.phone_number,
        alt_phone: created.alt_phone,
        org_id: actor.org.zolexora_org_id,
        product_scope: created.product_scope,
        status: created.status,
      },
    };
  };

  app.post<P>("/api/v1/organizations/:org/members", pre, async (req, reply) => {
    const actor = await actorFor(req, d, req.params.org);
    return reply.status(201).send(await createScopedMember(actor, req, req.body));
  });

  // Backwards-compatible create endpoint for FleetCores MembersPage
  app.post("/api/v1/auth/employee/create", pre, async (req, reply) => {
    const b = (req.body ?? {}) as { org_id?: string };
    if (!b.org_id || !isValidZolexoraOrgId(b.org_id)) {
      throw badRequest(`Invalid Zolexora Org ID format: "${b.org_id ?? ""}". Expected <userid>@zolexora.com`, "AUTH_INVALID_ORG_ID_FORMAT");
    }
    const actor = await actorFor(req, d, normalizeZolexoraOrgId(b.org_id));
    return reply.status(201).send(await createScopedMember(actor, req, req.body));
  });

  const bulkScopedMembers = async (actor: Actor, req: FastifyRequest, reply: any, rows: unknown[]) => {
    need(actor, "org:team:invite");
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 100) {
      throw badRequest("Provide between 1 and 100 members to create.");
    }
    const created: any[] = [];
    const errors: Array<{ row: number; code: string; message: string }> = [];
    for (let i = 0; i < rows.length; i += 1) {
      try {
        const res = await createScopedMember(actor, req, rows[i]);
        // Preserve the input row so product-side provisioning can associate
        // the generated login with its role-specific profile data.
        created.push({ ...res.employee, row: i + 1, member_id: res.member_id });
      } catch (err: any) {
        errors.push({
          row: i + 1,
          code: err?.code ?? "AUTH_BULK_ROW_ERROR",
          message: err?.message ?? "Failed to create member",
        });
      }
    }
    return reply.status(201).send({
      success: true,
      created_count: created.length,
      failed_count: errors.length,
      created,
      errors,
    });
  };

  app.post<P>("/api/v1/organizations/:org/members/bulk", pre, async (req, reply) => {
    const actor = await actorFor(req, d, req.params.org);
    const b = parse(z.object({ members: z.array(z.unknown()).min(1).max(100) }).strict(), req.body);
    return bulkScopedMembers(actor, req, reply, b.members);
  });

  app.post("/api/v1/auth/employee/bulk-create", pre, async (req, reply) => {
    const b = (req.body ?? {}) as { org_id?: string; employees?: unknown[] };
    if (!b.org_id || !isValidZolexoraOrgId(b.org_id)) {
      throw badRequest(`Invalid Zolexora Org ID format: "${b.org_id ?? ""}". Expected <userid>@zolexora.com`, "AUTH_INVALID_ORG_ID_FORMAT");
    }
    const actor = await actorFor(req, d, normalizeZolexoraOrgId(b.org_id));
    return bulkScopedMembers(actor, req, reply, b.employees ?? []);
  });

  app.patch<P<{ member: string }>>("/api/v1/organizations/:org/members/:member", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:team:manage");
    const e164Opt = z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/, "E.164, e.g. +919876543210").nullable().optional();
    const body = parse(
      z.object({
        org_role_id: id.optional(),
        status: z.enum(["active", "suspended"]).optional(),
        display_name: z.string().trim().max(160).optional(),
        legal_name: z.string().trim().max(160).nullable().optional(),
        email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
        phone_number: e164Opt,
        alt_phone: e164Opt,
      }).strict(),
      req.body,
    );
    const { m, orgRole } = await target(actor, req.params.member);
    notSelf(actor, m);
    protectOwner(actor, orgRole);

    if (
      body.display_name !== undefined ||
      body.legal_name !== undefined ||
      body.email !== undefined ||
      body.phone_number !== undefined ||
      body.alt_phone !== undefined
    ) {
      await d.team.updateMemberProfile(m.id, {
        display_name: body.display_name,
        legal_name: body.legal_name === "" ? null : body.legal_name,
        email: body.email,
        phone_number: body.phone_number,
        alt_phone: body.alt_phone,
      });
    }
    if (body.org_role_id && body.org_role_id !== orgRole?.id) {
      const role = await orgRoleOr404(actor, body.org_role_id, "org");
      if (role.disabled) throw badRequest("That role is disabled.");
      if (isOwnerRole(role)) throw badRequest("Members cannot be promoted to owner.");
      assertHolds(actor, rolePermissions(role));
      await d.team.setMemberRole(m.id, "org", role.id);
      await audit(d, req, actor.id, "member.role_changed", m.id, { from: orgRole?.key, to: role.key, role_id: role.id });
    }
    if (body.status && body.status !== m.status) {
      await d.team.setMemberStatus(m.id, body.status);
      if (body.status === "suspended") await d.security.revokeAccountSessions(m.id, "suspended");
      await audit(d, req, actor.id, `member.${body.status === "active" ? "reactivated" : "suspended"}`, m.id);
    }
    return { success: true, member: (await d.team.listMembers(actor.org.id)).find((x) => x.id === m.id) };
  });

  app.delete<P<{ member: string }>>("/api/v1/organizations/:org/members/:member", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    const { m, orgRole } = await target(actor, req.params.member);
    const leaving = actor.accountId === m.id;
    if (!leaving) {
      need(actor, "org:team:manage");
      protectOwner(actor, orgRole);
    }
    await d.security.revokeAccountSessions(m.id, leaving ? "left" : "removed");
    await d.team.deleteMember(m.id);
    await audit(d, req, actor.id, leaving ? "member.left" : "member.removed", m.id);
    return { success: true };
  });

  app.put<P<{ member: string; product: string }>>("/api/v1/organizations/:org/members/:member/roles/:product", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:roles:assign");
    const product = parse(productScope, req.params.product);
    const { role_id } = parse(z.object({ role_id: id.nullable() }).strict(), req.body);
    const { m, orgRole } = await target(actor, req.params.member);
    notSelf(actor, m);
    protectOwner(actor, orgRole);
    membersOnlyUnlessManager(actor, orgRole);
    if (m.product_scope !== "org" && m.product_scope !== product) {
      throw badRequest(`This member is scoped to "${m.product_scope}" and cannot hold roles in "${product}".`, "AUTH_PRODUCT_SCOPE_MISMATCH");
    }
    const before = await d.team.getMemberRole(m.id, product);
    if (before) assertHolds(actor, rolePermissions(before));
    if (role_id) {
      const role = await orgRoleOr404(actor, role_id, product);
      if (role.disabled) throw badRequest("That role is disabled.");
      assertHolds(actor, rolePermissions(role));
    }
    await d.team.setMemberRole(m.id, product, role_id);
    await audit(d, req, actor.id, "member.product_role_set", m.id, { product, from: before?.id ?? null, to: role_id });
    return { success: true };
  });

  app.put<P<{ member: string }>>("/api/v1/organizations/:org/members/:member/overrides", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:access:override");
    const b = parse(z.object({ permission: z.string(), effect: z.enum(["grant", "block"]).nullable() }).strict(), req.body);
    const { m } = await target(actor, req.params.member);
    notSelf(actor, m);
    const k = b.permission;
    const known =
      isOrgPermission(k) ||
      isCommonPermission(k) ||
      (isPermissionKey(k) && (await d.catalog.liveKeys(permissionPrefix(k))).has(k));
    if (!known) throw badRequest(`Unknown permission: ${k}`);
    if (b.effect === "grant" && (OWNER_ONLY.includes(k) || k === MFA_GATED)) throw badRequest(`${k} can't be given individually.`);
    if (b.effect === "grant" && !isOrgPermission(k) && !isCommonPermission(k) && m.product_scope !== "org" && permissionPrefix(k) !== m.product_scope) {
      throw badRequest(`Member is scoped to "${m.product_scope}".`, "AUTH_PRODUCT_SCOPE_MISMATCH");
    }
    assertHolds(actor, [k]);
    await d.team.setOverride(m.id, k, b.effect, actor.accountId);
    await audit(d, req, actor.id, "member.override_set", m.id, { permission: k, effect: b.effect });
    return { success: true };
  });

  app.post<P<{ member: string }>>("/api/v1/organizations/:org/members/:member/reset-password", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:team:manage");
    const { m, orgRole } = await target(actor, req.params.member);
    notSelf(actor, m);
    protectOwner(actor, orgRole);
    const b = parse(z.object({ password: z.string() }).strict(), req.body);
    const hash = await hashNewPassword(b.password);
    if (await d.pwned.isPwned(b.password)) {
      throw badRequest("This password has appeared in a data breach. Choose a different one.", "AUTH_PASSWORD_PWNED");
    }
    await d.repo.updateAccountPasswordById(m.id, hash);
    await d.security.revokeAccountSessions(m.id, "password_reset");
    await audit(d, req, actor.id, "member.password_reset", m.id);
    return { success: true };
  });

  // ── Roles ─────────────────────────────────────────────────────────────────
  app.get<P>("/api/v1/organizations/:org/roles", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    if (!actor.access.permissions.has("org:roles:assign")) need(actor, "org:team:view");
    const roles = await d.team.listRoles(actor.org.id);
    return {
      success: true,
      roles: roles.map((r) => ({ ...r, permissions: rolePermissions(r), blocks: r.built_in ? r.rules.map((x) => x.permission_key) : [] })),
    };
  });

  app.post<P>("/api/v1/organizations/:org/roles", pre, async (req, reply) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:roles:manage");
    const b = parse(
      z.object({
        scope: z.union([z.literal("org"), productScope]),
        name: z.string().trim().min(2).max(60),
        permissions: z.array(z.string()).max(500),
      }).strict(),
      req.body,
    );
    const key = slug(b.name);
    if (key.length < 2) throw badRequest("Use letters or digits in the role name.");
    await validateRoleKeys(actor, b.scope, b.permissions);
    try {
      const role = await d.team.createRole(actor.org.id, b.scope, key, b.name, b.permissions, actor.accountId);
      await audit(d, req, actor.id, "role.created", role.id, { scope: b.scope, name: b.name, permissions: b.permissions });
      return reply.status(201).send({ success: true, role: { ...role, permissions: rolePermissions(role) } });
    } catch (err: any) {
      if (err?.code === "23505") throw conflict("A role with this name already exists.", "ROLE_EXISTS");
      throw err;
    }
  });

  app.patch<P<{ role: string }>>("/api/v1/organizations/:org/roles/:role", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:roles:manage");
    const b = parse(
      z.object({
        name: z.string().trim().min(2).max(60).optional(),
        permissions: z.array(z.string()).max(500).optional(),
        blocks: z.array(z.string()).max(100).optional(),
        disabled: z.boolean().optional(),
        move_to: id.nullable().optional(),
      }).strict(),
      req.body,
    );
    const role = await orgRoleOr404(actor, req.params.role);
    if (isOwnerRole(role)) throw denied("The owner role can't be changed.");
    await notOwnRole(actor, role);

    if (role.built_in) {
      if (b.permissions || b.name) throw badRequest("Built-in roles keep their name and permissions; use blocks to take some away.");
      assertHolds(actor, BUILT_IN_GRANTS[role.key as BuiltInOrgRole]);
      if (b.blocks) {
        const base = new Set(BUILT_IN_GRANTS[role.key as BuiltInOrgRole]);
        const bad = b.blocks.filter((k) => !base.has(k));
        if (bad.length) throw badRequest(`Not in the ${role.name} role: ${bad.join(", ")}`);
      }
    } else {
      if (b.blocks) throw badRequest("Custom roles: change their permissions instead of blocking.");
      assertHolds(actor, rolePermissions(role));
      if (b.permissions) await validateRoleKeys(actor, role.scope, b.permissions);
    }

    if (b.disabled === true && !role.disabled) await moveMembers(actor, role, b.move_to);
    const updated = await d.team.updateRole(actor.org.id, role.id, {
      name: b.name,
      rules: role.built_in ? b.blocks : b.permissions,
      effect: role.built_in ? "block" : "grant",
      disabled: b.disabled,
    });
    await audit(d, req, actor.id, "role.updated", role.id, b);
    return { success: true, role: { ...updated, permissions: rolePermissions(updated) } };
  });

  app.delete<P<{ role: string }>>("/api/v1/organizations/:org/roles/:role", pre, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:roles:manage");
    const { move_to } = parse(z.object({ move_to: id.optional() }), req.query);
    const role = await orgRoleOr404(actor, req.params.role);
    if (role.built_in) throw badRequest("Built-in roles can be disabled, not deleted.");
    await notOwnRole(actor, role);
    assertHolds(actor, rolePermissions(role));
    const moveTo = await checkMoveTarget(actor, role, move_to ?? null);
    await d.team.deleteRole(actor.org.id, role.id, moveTo);
    await audit(d, req, actor.id, "role.deleted", role.id, { move_to: moveTo });
    return { success: true };
  });

  async function checkMoveTarget(actor: Actor, role: RoleRow, moveTo: string | null): Promise<string | null> {
    const holders = (await d.team.listRoles(actor.org.id)).find((r) => r.id === role.id)?.members ?? 0;
    if (!holders) return moveTo;
    if (!moveTo) {
      if (role.scope === "org") throw badRequest("Choose the role its people move to (move_to).", "ROLE_MOVE_REQUIRED");
      return null;
    }
    const to = await orgRoleOr404(actor, moveTo, role.scope);
    if (to.id === role.id || to.disabled) throw badRequest("Move people to a different, enabled role.");
    if (isOwnerRole(to)) throw denied("People can't be moved into the owner role this way.");
    assertHolds(actor, rolePermissions(to));
    return to.id;
  }
  async function moveMembers(actor: Actor, role: RoleRow, moveTo: string | null | undefined) {
    const to = await checkMoveTarget(actor, role, moveTo ?? null);
    await d.team.moveRoleMembers(role.id, to);
  }
}
