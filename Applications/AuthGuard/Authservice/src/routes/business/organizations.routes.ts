import { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { isValidZolexoraOrgId, normalizeZolexoraOrgId } from "@zolexora/utils";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { ADMINCORE_PERMISSION, requireAdmincorePermission } from "../../rbac/admincore-permissions.js";
import { businessKindFromPan, normalizeId, PAN_RE } from "../../business/identifiers.js";
import { last4 } from "../../services/cipher.service.js";
import { OrgRow, ORG_EDITABLE } from "../../stores/team.store.js";
import { actorFor, audit, badRequest, BusinessDeps, conflict, denied, need, notFound, parse } from "./context.js";

const address = z.object({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(100),
  pincode: z.string().trim().regex(/^[0-9]{6}$/, "6-digit PIN code"),
  country: z.string().trim().length(2).default("IN"),
});
const phone = z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/, "E.164, e.g. +919876543210");
const email = z.string().trim().toLowerCase().email().max(254);
const name = z.string().trim().min(2).max(200);
const activity = z.string().trim().regex(/^[a-z0-9_]{2,40}$/);

const profilePatch = z
  .object({
    display_name: z.string().trim().min(1).max(160).optional(),
    legal_name: name.optional(),
    trade_name: name.nullable().optional(),
    avatar_url: z.string().url().max(500).nullable().optional(),
    logo_url: z.string().url().max(500).nullable().optional(),
    addresses: z.array(address.extend({ label: z.string().trim().max(40).optional() })).max(10).optional(),
    address: address.nullable().optional(),
    activity_primary: activity.nullable().optional(),
    activity_others: z.array(activity).max(10).optional(),
  })
  .strict();

const orgPatch = z
  .object({
    legal_name: name.optional(),
    trade_name: name.nullable().optional(),
    email: email.nullable().optional(),
    phone: phone.nullable().optional(),
    address: address.nullable().optional(),
    logo_url: z.string().url().max(500).nullable().optional(),
    activity_primary: activity.nullable().optional(),
    activity_others: z.array(activity).max(10).optional(),
  })
  .strict();

export const orgView = (o: OrgRow) => ({
  zolexora_org_id: o.zolexora_org_id,
  name: o.name,
  status: o.status,
  legal_name: o.legal_name,
  trade_name: o.trade_name,
  business_kind: o.business_kind,
  pan_holder_type: o.pan_holder_type,
  pan_last4: o.pan_last4,
  email: o.email,
  phone: o.phone,
  address: o.address,
  logo_url: o.logo_url,
  activity_primary: o.activity_primary,
  activity_others: o.activity_others,
  official_activities: o.official_activities,
  mfa_policy: o.mfa_policy,
  created_at: o.created_at,
});

export async function organizationRoutes(
  app: FastifyInstance,
  d: BusinessDeps & { onOrgEdited: (org: OrgRow, changed: string[]) => Promise<void> },
) {
  const authenticate = createAuthMiddleware({ tokenService: d.tokens, repo: d.repo });

  const checkActivities = async (b: { activity_primary?: string | null; activity_others?: string[] }) => {
    const keys = [b.activity_primary, ...(b.activity_others ?? [])].filter((k): k is string => !!k);
    if (!keys.length) return;
    const known = new Set((await d.team.listActivityGroups()).map((g) => g.key));
    const bad = keys.filter((k) => !known.has(k));
    if (bad.length) throw badRequest(`Unknown activity: ${bad.join(", ")}. See GET /api/v1/activity-groups.`, "ORG_UNKNOWN_ACTIVITY");
  };

  const primaryAccountOnly = async (req: FastifyRequest) => {
    if (req.tokenPayload?.type !== "account") throw denied("Sign in with your Zolexora account.");
    const acc = await d.repo.getAccountById(req.user!.uid);
    if (!acc || acc.status !== "active") throw denied("Account is not active.");
    if (acc.account_type === "member") {
      throw denied("Scoped member accounts are managed by their parent organisation.");
    }
    return acc;
  };

  // ── Unified Account Profile (for myaccount.zolexora.com) ──────────────────
  app.get("/api/v1/me/profile", { preHandler: [authenticate] }, async (req) => {
    if (req.tokenPayload?.type !== "account") throw denied("Sign in with your Zolexora account.");
    const acc = await d.repo.getAccountById(req.user!.uid);
    if (!acc) throw notFound("Account not found.");
    return {
      success: true,
      profile: {
        id: acc.id,
        account_type: acc.account_type,
        zolexora_id: acc.zolexora_id,
        email: acc.email,
        phone_number: acc.phone_number,
        display_name: acc.display_name,
        legal_name: acc.legal_name,
        trade_name: acc.trade_name,
        avatar_url: acc.avatar_url,
        logo_url: acc.logo_url,
        addresses: acc.addresses,
        address: acc.address,
        pan_holder_type: acc.pan_holder_type,
        business_kind: acc.business_kind,
        pan_last4: acc.pan_last4,
        activity_primary: acc.activity_primary,
        activity_others: acc.activity_others,
        official_activities: acc.official_activities,
        mfa_policy: acc.mfa_policy,
        parent_org_id: acc.parent_org_id,
        product_scope: acc.product_scope,
        email_verified: acc.email_verified,
        phone_verified: acc.phone_verified,
        created_at: acc.created_at,
      },
    };
  });

  app.patch("/api/v1/me/profile", { preHandler: [authenticate] }, async (req) => {
    const acc = await primaryAccountOnly(req);
    const p = parse(profilePatch, req.body);
    await checkActivities(p);

    if (acc.account_type === "user") {
      const r = await d.repo.authDb.query(
        `UPDATE zolexora_accounts
         SET display_name = COALESCE($2, display_name),
             avatar_url = CASE WHEN $3 THEN $4 ELSE avatar_url END,
             addresses = COALESCE($5::jsonb, addresses)
         WHERE id = $1
         RETURNING id, account_type, zolexora_id, email, phone_number, display_name, avatar_url, addresses`,
        [acc.id, p.display_name ?? null, p.avatar_url !== undefined, p.avatar_url ?? null, p.addresses ? JSON.stringify(p.addresses) : null],
      );
      return { success: true, profile: r.rows[0] };
    }

    const patch: Record<string, unknown> = {};
    for (const k of ORG_EDITABLE) if ((p as any)[k] !== undefined) patch[k] = (p as any)[k];
    const org = (await d.team.getOrgById(acc.id))!;
    const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify((org as any)[k] ?? null));
    const updated = await d.team.updateOrg(acc.id, patch);
    if (p.display_name && !p.legal_name && !p.trade_name) {
      await d.repo.authDb.query("UPDATE zolexora_accounts SET display_name = $2 WHERE id = $1", [acc.id, p.display_name]);
    }
    if (changed.length) {
      await audit(d, req, acc.id, "org.updated", updated.id, { changed });
      await d.onOrgEdited(updated, changed);
    }
    return { success: true, profile: orgView(updated), organization: orgView(updated), changed };
  });

  // ── Optional post-login PAN binding for KYC/KYB (on myaccount.zolexora.com)
  app.put<{ Params: { org: string } }>("/api/v1/organizations/:org/compliance-pan", { preHandler: [authenticate] }, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:verification:submit");
    if (actor.org.pan_hash) {
      throw conflict("PAN is already registered for this business and cannot be changed.", "ORG_PAN_LOCKED");
    }
    const b = parse(
      z.object({
        pan: z.string(),
        has_business_registration: z.boolean().optional(),
        has_llpin: z.boolean().optional(),
      }).strict(),
      req.body,
    );
    const pan = normalizeId(b.pan);
    if (!PAN_RE.test(pan)) throw badRequest("Enter a valid PAN, e.g. ABCDE1234F.", "ORG_INVALID_PAN");
    const kind = businessKindFromPan(pan, b);
    if (!kind) throw badRequest("This PAN type can't own a business here.", "ORG_UNSUPPORTED_PAN_TYPE");
    if (pan[3] === "P" && b.has_business_registration === undefined) {
      throw badRequest("For a personal PAN, specify has_business_registration.", "ORG_FOLLOW_UP_REQUIRED");
    }
    if (pan[3] === "F" && b.has_llpin === undefined) {
      throw badRequest("For a firm PAN, specify has_llpin.", "ORG_FOLLOW_UP_REQUIRED");
    }
    const panHash = d.cipher.hash(`pan:${pan}`);
    if (pan[3] !== "P" && (await d.team.countOrgsWithPan(panHash, actor.org.id)) > 0) {
      throw conflict("A business with this PAN already exists.", "ORG_PAN_EXISTS");
    }
    const updated = await d.team.updateOrg(actor.org.id, {
      pan_holder_type: pan[3],
      business_kind: kind,
      pan_encrypted: d.cipher.encrypt(pan),
      pan_last4: last4(pan),
      pan_hash: panHash,
    });
    await audit(d, req, actor.id, "org.pan_linked", updated.id, { business_kind: kind });
    return { success: true, organization: orgView(updated) };
  });

  app.get<{ Params: { org: string } }>("/api/v1/organizations/:org", { preHandler: [authenticate] }, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:profile:view");
    return { success: true, organization: orgView(actor.org), role: actor.access.orgRoleKey };
  });

  app.patch<{ Params: { org: string } }>("/api/v1/organizations/:org", { preHandler: [authenticate] }, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:profile:edit");
    const p = parse(orgPatch, req.body);
    await checkActivities(p);
    const patch: Record<string, unknown> = {};
    for (const k of ORG_EDITABLE) if (p[k] !== undefined) patch[k] = p[k];
    const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify((actor.org as any)[k] ?? null));
    const org = await d.team.updateOrg(actor.org.id, patch);
    if (changed.length) {
      await audit(d, req, actor.id, "org.updated", org.id, { changed });
      await d.onOrgEdited(org, changed);
    }
    return { success: true, organization: orgView(org), changed };
  });

  app.put<{ Params: { org: string } }>("/api/v1/organizations/:org/security", { preHandler: [authenticate] }, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    need(actor, "org:security:manage");
    const { mfa_policy } = parse(z.object({ mfa_policy: z.enum(["off", "optional", "required"]) }).strict(), req.body);
    const org = await d.team.updateOrg(actor.org.id, { mfa_policy });
    await audit(d, req, actor.id, "org.security_changed", org.id, { from: actor.org.mfa_policy, to: mfa_policy });
    return { success: true, organization: orgView(org) };
  });

  app.post<{ Params: { org: string } }>("/api/v1/organizations/:org/close", { preHandler: [authenticate] }, async (req) => {
    const actor = await actorFor(req, d, req.params.org);
    if (!actor.isPlatformAdmin) need(actor, "org:business:close");
    const { confirm } = parse(z.object({ confirm: z.string() }).strict(), req.body);
    if (confirm.trim().toLowerCase() !== actor.org.zolexora_org_id.toLowerCase()) {
      throw badRequest("Type the business id to confirm closing it.", "ORG_CLOSE_CONFIRM");
    }
    await d.team.updateOrg(actor.org.id, { status: "deactivated" });
    await d.security.revokeOrgSessions(actor.org.id, "business_closed");
    await audit(d, req, actor.id, "org.closed", actor.org.id);
    return { success: true };
  });

  // ── Partner Zolexora ID reservation / verification ────────────────────────
  app.post("/api/v1/partners/reserve-id", { preHandler: [authenticate] }, async (req) => {
    const body = parse(
      z.object({
        kind: z.enum(["client", "vendor", "service_provider"]),
        is_zolexora_user: z.boolean().default(false),
        zolexora_id: z.string().trim().max(64).optional(),
        owner_org_id: z.string().uuid().optional(),
        display_name: z.string().trim().max(200).optional(),
        product_scope: z.string().trim().max(32).optional(),
      }).strict(),
      req.body,
    );

    if (body.is_zolexora_user) {
      if (!body.zolexora_id || !isValidZolexoraOrgId(body.zolexora_id)) {
        throw badRequest("Provide a valid Zolexora ID (e.g. company@zolexora.com).", "PARTNER_INVALID_ZOLEXORA_ID");
      }
      const normalized = normalizeZolexoraOrgId(body.zolexora_id);
      const org = await d.team.getOrg(normalized);
      if (!org || org.status === "deactivated") {
        throw notFound(`No active Zolexora business found for '${normalized}'.`);
      }
      return { success: true, zolexora_id: org.zolexora_org_id, organization_name: org.name, verified: true };
    }

    const ownerOrgId = body.owner_org_id ?? (req.user?.org_id ? (await d.team.getOrg(req.user.org_id))?.id : undefined);
    if (!ownerOrgId) {
      throw badRequest("owner_org_id is required to register an external partner.", "PARTNER_OWNER_ORG_REQUIRED");
    }
    const reserved = await d.team.reservePartnerZolexoraId(
      body.kind,
      ownerOrgId,
      body.product_scope || req.user?.product || "fleetcores",
      body.display_name,
    );
    return { success: true, zolexora_id: reserved, verified: false };
  });

  // ── Business activities ───────────────────────────────────────────────────
  app.get("/api/v1/activity-groups", async () => ({ success: true, groups: await d.team.listActivityGroups() }));

  const adminOnly = (
    req: FastifyRequest,
    permission: typeof ADMINCORE_PERMISSION[keyof typeof ADMINCORE_PERMISSION],
  ) => {
    requireAdmincorePermission(req, permission);
  };
  app.get("/api/v1/admin/activity-groups", { preHandler: [authenticate] }, async (req) => {
    adminOnly(req, ADMINCORE_PERMISSION.identitySettingsRead);
    return { success: true, groups: await d.team.listActivityGroups(true) };
  });
  app.put<{ Params: { key: string } }>("/api/v1/admin/activity-groups/:key", { preHandler: [authenticate] }, async (req) => {
    adminOnly(req, ADMINCORE_PERMISSION.identityConfigure);
    const g = parse(
      z.object({
        label: z.string().trim().min(2).max(100),
        hidden: z.boolean().default(false),
        sort_order: z.number().int().min(0).max(10_000).default(100),
      }).strict(),
      req.body,
    );
    if (!/^[a-z0-9_]{2,40}$/.test(req.params.key)) throw badRequest("Key: lowercase letters, digits and _.");
    const saved = await d.team.saveActivityGroup({ key: req.params.key, ...g });
    await audit(d, req, `admin:${req.user!.uid}`, "activity_group.saved", req.params.key, g);
    return { success: true, group: saved };
  });
}
