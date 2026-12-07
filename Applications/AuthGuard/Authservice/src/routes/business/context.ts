import { FastifyRequest } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/error-handler.js";
import { Access, MFA_SENSITIVE } from "../../rbac/engine.js";
import { BUILT_IN_GRANTS, BuiltInOrgRole, COMMON_PERMISSIONS, ORG_PERMISSIONS } from "../../rbac/permissions.js";
import { AccountSessionService } from "../../services/account-session.service.js";
import { CipherService } from "../../services/cipher.service.js";
import { MailService } from "../../services/mail.service.js";
import { PwnedPasswordService } from "../../services/pwned.service.js";
import { TokenService } from "../../services/token.service.js";
import { TurnstileService } from "../../services/turnstile.service.js";
import { LockoutService } from "../../services/lockout.service.js";
import { CatalogStore } from "../../stores/catalog.store.js";
import { SecurityStore } from "../../stores/security.store.js";
import { matchTotp } from "../../services/totp.service.js";
import { OrgRow, TeamStore } from "../../stores/team.store.js";
import { PostgresAuthRepository } from "../../repositories/postgres-auth.repository.js";
import { RoleRow } from "../../rbac/engine.js";
import { getRemoteIp } from "../auth/request.js";
import { isFullPlatformAdmin } from "../../rbac/admincore-permissions.js";

export interface BusinessDeps {
  repo: PostgresAuthRepository;
  team: TeamStore;
  security: SecurityStore;
  catalog: CatalogStore;
  sessions: AccountSessionService;
  tokens: TokenService;
  cipher: CipherService;
  mail: MailService;
  pwned: PwnedPasswordService;
  lockout: LockoutService;
  turnstile: TurnstileService;
  productKeys: Record<string, string>;
}

export const badRequest = (message: string, code = "BAD_REQUEST") => new AppError({ statusCode: 400, code, message });
export const notFound = (message = "Not found.") => new AppError({ statusCode: 404, code: "NOT_FOUND", message });
export const conflict = (message: string, code = "CONFLICT") => new AppError({ statusCode: 409, code, message });
export const denied = (message: string) => new AppError({ statusCode: 403, code: "AUTH_FORBIDDEN", message });

export interface Actor {
  org: OrgRow;
  accountId: string | null; // null for platform admins repairing a business
  isMemberAccount: boolean;
  access: Access;
  isPlatformAdmin: boolean;
  id: string; // for audit: account id or "admin:<id>"
}

const ALL = new Set([...Object.keys(ORG_PERMISSIONS), ...Object.keys(COMMON_PERMISSIONS)]);

/**
 * Resolves the caller acting on organisation `orgParam` from live DB state:
 * - full superadmin: full org/common repair access
 * - organisation account matching orgParam: owner (full access)
 * - member account with parent_org_id === org.id: computed RBAC access
 */
export async function actorFor(req: FastifyRequest, d: BusinessDeps, orgParam: string): Promise<Actor> {
  const u = req.user!;
  if (u.is_platform_admin && !isFullPlatformAdmin(u)) {
    throw denied("Platform-wide organisation access is reserved for full superadmins.");
  }
  const org = await d.team.getOrg(orgParam);
  if (!org || org.status === "deactivated") throw notFound("Business not found.");

  if (u.is_platform_admin) {
    const access: Access = { isOwner: false, orgRoleKey: null, permissions: new Set(ALL), explain: {}, mfaSetupRequired: false };
    return { org, accountId: null, isMemberAccount: false, access, isPlatformAdmin: true, id: `admin:${u.uid}` };
  }

  const caller = await d.repo.getAccountById(u.uid);
  if (!caller || caller.status !== "active") throw denied("Account is not active.");

  const ownsOrg = caller.account_type === "organisation" && caller.id === org.id;
  const memberOfOrg = caller.account_type === "member" && caller.parent_org_id === org.id;
  if (!ownsOrg && !memberOfOrg) {
    throw denied("You do not belong to this business.");
  }

  const ctx = await d.sessions.resolveAccess(caller.id, req.user?.product ?? null, Boolean(req.tokenPayload?.mfa));
  if (!ctx) throw denied("Access could not be resolved.");

  const access: Access = {
    isOwner: ctx.isOwner,
    orgRoleKey: ctx.orgRoleKey,
    permissions: new Set(ctx.permissions),
    explain: ctx.explain,
    mfaSetupRequired: ctx.mfaSetupRequired,
  };

  if (org.mfa_policy === "required" && !req.tokenPayload?.mfa) {
    for (const k of MFA_SENSITIVE) {
      if (access.permissions.delete(k)) (access.explain[k] ??= []).push("needs a session opened with an MFA code");
    }
  }

  return {
    org,
    accountId: caller.id,
    isMemberAccount: caller.account_type === "member",
    access,
    isPlatformAdmin: false,
    id: caller.id,
  };
}

export function need(actor: Actor, permission: string): void {
  if (!actor.access.permissions.has(permission)) {
    throw denied(actor.access.explain[permission]?.at(-1) ? `Not allowed: ${actor.access.explain[permission].at(-1)}.` : `You need ${permission}.`);
  }
}

export function rolePermissions(role: RoleRow): string[] {
  if (role.built_in) {
    const blocked = new Set(role.rules.filter((r) => r.effect === "block").map((r) => r.permission_key));
    return (BUILT_IN_GRANTS[role.key as BuiltInOrgRole] ?? []).filter((p) => !blocked.has(p));
  }
  return role.rules.filter((r) => r.effect === "grant").map((r) => r.permission_key);
}

export function assertHolds(actor: Actor, keys: Iterable<string>): void {
  if (actor.access.isOwner || actor.isPlatformAdmin) return;
  const missing = [...keys].filter((k) => !actor.access.permissions.has(k));
  if (missing.length) throw denied(`You can't give permissions you don't have: ${missing.join(", ")}.`);
}

export async function audit(
  d: BusinessDeps,
  req: FastifyRequest,
  actor: string | null,
  action: string,
  target: string | null,
  details: unknown = null,
) {
  await d.repo.authDb.query(
    "INSERT INTO zolexora_auth_audit_logs (actor_id, action, target_id, details, ip_address) VALUES ($1, $2, $3, $4::jsonb, $5)",
    [actor, action, target, details === null ? null : JSON.stringify(details), getRemoteIp(req)],
  );
}

export const clientInfo = (req: FastifyRequest) => ({
  userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null,
  ip: getRemoteIp(req),
});

export const parse = <S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw badRequest(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), "VALIDATION_ERROR");
  return r.data;
};

export async function checkMfaCode(d: BusinessDeps, accountId: string, code: unknown): Promise<"ok" | "bad" | "not_enrolled"> {
  const f = await d.security.getFactor(accountId);
  if (!f?.confirmed_at) return "not_enrolled";
  const step = matchTotp(d.cipher.decrypt(f.secret_encrypted), code);
  if (step === null) return "bad";
  return (await d.security.useStep(f.id, step, false)) ? "ok" : "bad";
}

export const mfaError = (code: "AUTH_MFA_REQUIRED" | "AUTH_MFA_INVALID", message: string) =>
  new AppError({ statusCode: 401, code, message });

export async function requireFreshMfa(d: BusinessDeps, actor: Actor, code: unknown, mandatory = false): Promise<void> {
  if (!actor.accountId) return; // platform admin repair
  const r = await checkMfaCode(d, actor.accountId, code);
  if (r === "ok") return;
  if (r === "not_enrolled" && !mandatory) return;
  if (r === "not_enrolled") throw denied("Set up an authenticator app first (MFA).");
  throw mfaError(code ? "AUTH_MFA_INVALID" : "AUTH_MFA_REQUIRED", code ? "That code is not valid." : "Enter the code from your authenticator app.");
}
