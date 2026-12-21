import { createHash } from "node:crypto";
import { FastifyInstance } from "fastify";
import { z } from "zod";
import { hashPassword, verifyPassword } from "@zolexora/utils";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { IAuthRepository } from "../../repositories/types.js";
import { TurnstileService } from "../../services/turnstile.service.js";
import { LockoutService } from "../../services/lockout.service.js";
import { TokenService } from "../../services/token.service.js";
import { AppError } from "../../plugins/error-handler.js";
import { CONSTANTS } from "../../config/constants.js";
import { CipherService } from "../../services/cipher.service.js";
import { SecurityStore } from "../../stores/security.store.js";
import { assertPasswordSize, getRemoteIp, getTurnstileToken } from "./request.js";
import { parse } from "../business/context.js";
import { ADMINCORE_PERMISSION, requireAdmincorePermission } from "../../rbac/admincore-permissions.js";

const ADMINCORE_PRODUCT = "zolexora-admincore";

function s256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

interface AdminLoginBody {
  username_or_email?: string;
  email?: string;
  username?: string;
  password?: string;
  turnstile_token?: string;
}

export async function track3AdminRoutes(
  app: FastifyInstance,
  opts: {
    repo: IAuthRepository;
    turnstile: TurnstileService;
    lockout: LockoutService;
    tokenService: TokenService;
    security: SecurityStore;
    cipher: CipherService;
    allowedRedirectOrigins: string[];
  },
) {
  const tags = ["Platform Admin"];
  const authenticate = createAuthMiddleware({ tokenService: opts.tokenService, repo: opts.repo });
  const adminRoles = ["superadmin", "operations_admin", "security_reviewer", "security_config_admin", "email_operator", "auditor"] as const;
  const allowedOrigins = new Set(
    opts.allowedRedirectOrigins.map((value) => {
      try {
        return new URL(value).origin;
      } catch {
        return value.replace(/\/+$/, "");
      }
    }),
  );

  const assertAdmincoreRedirect = (rawUrl: string): string => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new AppError({ statusCode: 400, code: "OAUTH_INVALID_REDIRECT_URI", message: "Invalid redirect_uri." });
    }
    const host = parsed.hostname.toLowerCase();
    const localHttp = parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost"));
    if ((!localHttp && parsed.protocol !== "https:") || !allowedOrigins.has(parsed.origin) ||
      parsed.pathname !== "/auth/callback" || parsed.search || parsed.hash) {
      throw new AppError({ statusCode: 400, code: "OAUTH_REDIRECT_FORBIDDEN", message: "Admincore callback URI is not allowed." });
    }
    return parsed.toString();
  };

  app.get("/api/v1/admin/platform-admins", { preHandler: [authenticate] }, async (req) => {
    requireAdmincorePermission(req, ADMINCORE_PERMISSION.adminsManage);
    const admins = await opts.repo.listPlatformAdmins();
    return { admins: admins.map(({ id, username, email, role, status, is_platform_admin }) => ({ id, username, email, role, status, is_platform_admin })) };
  });

  app.post("/api/v1/admin/platform-admins", { preHandler: [authenticate] }, async (req) => {
    requireAdmincorePermission(req, ADMINCORE_PERMISSION.adminsManage);
    const body = parse(z.object({
      username: z.string().trim().min(3).max(80).regex(/^[a-zA-Z0-9_.-]+$/),
      email: z.string().trim().email().max(254),
      password: z.string().min(12).max(1024),
      role: z.enum(adminRoles),
    }).strict(), req.body);
    const email = body.email.toLowerCase();
    const admin = await opts.repo.createPlatformAdmin({
      zolexora_id: email,
      username: body.username.toLowerCase(),
      email,
      password_hash: await hashPassword(body.password),
      role: body.role,
      permissions: ["*"],
    });
    if (!admin) throw new AppError({ statusCode: 409, code: "AUTH_ADMIN_EXISTS", message: "An administrator already uses that email or username." });
    return { admin: { id: admin.id, username: admin.username, email: admin.email, role: admin.role, status: admin.status, is_platform_admin: admin.is_platform_admin } };
  });

  app.patch<{ Params: { id: string } }>("/api/v1/admin/platform-admins/:id", { preHandler: [authenticate] }, async (req) => {
    requireAdmincorePermission(req, ADMINCORE_PERMISSION.adminsManage);
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const body = parse(z.object({ role: z.enum(adminRoles), status: z.enum(["active", "suspended", "deactivated"]) }).strict(), req.body);
    const target = await opts.repo.getAdminById(id);
    if (!target) throw new AppError({ statusCode: 404, code: "AUTH_ADMIN_NOT_FOUND", message: "Administrator not found." });
    if (target.id === req.user?.uid && (body.status !== "active" || body.role !== "superadmin")) {
      throw new AppError({ statusCode: 400, code: "AUTH_ADMIN_SELF_CHANGE", message: "You cannot suspend or demote your own account." });
    }
    if (target.role === "superadmin" && target.status === "active" && (body.role !== "superadmin" || body.status !== "active")) {
      const activeSuperadmins = (await opts.repo.listPlatformAdmins()).filter((admin) => admin.role === "superadmin" && admin.status === "active");
      if (activeSuperadmins.length <= 1) throw new AppError({ statusCode: 400, code: "AUTH_LAST_SUPERADMIN", message: "At least one active superadmin must remain." });
    }
    const updated = await opts.repo.updatePlatformAdmin(target.id, body.role, body.status);
    if (!updated) throw new AppError({ statusCode: 404, code: "AUTH_ADMIN_NOT_FOUND", message: "Administrator not found." });
    if (body.status !== "active" || target.role !== body.role) {
      await opts.repo.revokeToken(target.id, "user_all_tokens", "Platform administrator access changed", req.user?.uid ?? target.id);
    }
    return { admin: { id: updated.id, username: updated.username, email: updated.email, role: updated.role, status: updated.status, is_platform_admin: updated.is_platform_admin } };
  });

  // Validate the exact redirect before MyAccount displays its password form.
  // The result reveals only whether this callback is allowed, not the allowlist.
  app.post(
    "/api/v1/auth/admin/oauth/validate",
    { schema: { description: "Validate an Admincore callback before administrator sign-in", tags } },
    async (req) => {
      const b = parse(
        z.object({
          product: z.literal(ADMINCORE_PRODUCT),
          redirect_uri: z.string().url().max(1000),
        }).strict(),
        req.body,
      );
      assertAdmincoreRedirect(b.redirect_uri);
      return { success: true };
    },
  );

  // 1. Platform admin login (DB-backed lockout across replicas)
  app.post<{ Body: AdminLoginBody }>(
    "/api/v1/auth/admin/login",
    { schema: { description: "Platform Admin internal login", tags } },
    async (req, reply) => {
      const body = req.body ?? {};
      const ip = getRemoteIp(req);
      await opts.turnstile.verifyToken(getTurnstileToken(req), {
        remoteIp: ip,
        expectedAction: "track3-admin-authentication",
      });

      const identifier = (body.username_or_email || body.email || body.username || "").toLowerCase().trim();
      const keys = [`admin:ip:${ip}`, `admin:attempt:${ip}:${identifier}`];
      await opts.lockout.check(keys);

      const password = body.password ?? "";
      assertPasswordSize(password);

      const admin = identifier ? await opts.repo.getAdminByIdentifier(identifier) : null;
      if (!admin || !(await verifyPassword(password, admin.password_hash))) {
        await opts.lockout.failure(keys, ip);
        throw new AppError({ statusCode: 401, code: "AUTH_INVALID_ADMIN_CREDENTIALS", message: "Invalid admin credentials" });
      }
      if (admin.status !== "active" || !admin.is_platform_admin) {
        throw new AppError({ statusCode: 403, code: "AUTH_ADMIN_ACCESS_DENIED", message: "Admin account suspended" });
      }
      await opts.lockout.success(keys, ip);
      const revoked = await opts.repo.revokeToken(admin.id, "user_all_tokens", "Superseded by new login", admin.id);

      const claims = {
        zolexora_id: admin.zolexora_id,
        role: admin.role,
        permissions: admin.permissions,
        is_platform_admin: true,
      };
      return reply.status(200).send({
        success: true,
        customToken: opts.tokenService.mintAdminCustomToken(admin.id, claims, admin.email, {
          iatMs: Math.ceil(revoked.revoked_at) + 1,
        }),
        admin: { id: admin.id, email: admin.email, ...claims },
      });
    },
  );

  // Admincore uses the central MyAccount portal, while credentials and authority stay on the isolated admin track.
  app.post(
    "/api/v1/auth/admin/oauth/authorize",
    {
      preHandler: [authenticate],
      schema: { description: "Issue a one-time Admincore PKCE code for an authenticated platform administrator", tags },
    },
    async (req) => {
      if (req.tokenPayload?.type !== "platform_admin" || req.user?.is_platform_admin !== true) {
        throw new AppError({ statusCode: 403, code: "AUTH_FORBIDDEN", message: "Platform administrator authentication is required." });
      }
      const b = parse(
        z.object({
          product: z.literal(ADMINCORE_PRODUCT),
          redirect_uri: z.string().url().max(1000),
          code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, "PKCE S256 code_challenge required"),
          code_challenge_method: z.literal("S256").default("S256"),
        }).strict(),
        req.body,
      );
      const redirectUri = assertAdmincoreRedirect(b.redirect_uri);
      const admin = await opts.repo.getAdminById(req.user.uid);
      if (!admin || admin.status !== "active" || !admin.is_platform_admin) {
        throw new AppError({ statusCode: 403, code: "AUTH_ADMIN_ACCESS_DENIED", message: "Admin account is not active." });
      }

      const parent = req.tokenPayload;
      const code = CipherService.token();
      await opts.security.createAdminOAuthCode({
        code_hash: opts.cipher.hash(`admin-oauth:${code}`),
        admin_id: admin.id,
        parent_token_jti: parent.jti,
        parent_token_iat: parent.iat,
        parent_token_iat_ms: parent.iat_ms ?? parent.iat * 1000,
        product: ADMINCORE_PRODUCT,
        redirect_uri: redirectUri,
        code_challenge: b.code_challenge,
        expires_at: new Date(Date.now() + CONSTANTS.BUSINESS.OAUTH_CODE_TTL_SECONDS * 1000),
      });
      return { success: true, code, expires_in: CONSTANTS.BUSINESS.OAUTH_CODE_TTL_SECONDS };
    },
  );

  app.post(
    "/api/v1/auth/admin/oauth/token",
    { schema: { description: "Exchange a one-time Admincore PKCE code for an isolated platform-admin token", tags } },
    async (req) => {
      const b = parse(
        z.object({
          grant_type: z.literal("authorization_code"),
          code: z.string().min(20).max(300),
          code_verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, "PKCE S256 code_verifier required"),
          redirect_uri: z.string().url().max(1000),
        }).strict(),
        req.body,
      );
      const redirectUri = assertAdmincoreRedirect(b.redirect_uri);
      const row = await opts.security.consumeAdminOAuthCode(
        opts.cipher.hash(`admin-oauth:${b.code}`),
        redirectUri,
        s256Challenge(b.code_verifier),
      );
      if (!row || row.product !== ADMINCORE_PRODUCT) {
        throw new AppError({ statusCode: 401, code: "OAUTH_INVALID_GRANT", message: "Authorization code is invalid or expired." });
      }
      const parentRevoked = await opts.repo.isTokenRevoked(
        row.admin_id,
        row.parent_token_jti,
        Number(row.parent_token_iat),
        Number(row.parent_token_iat_ms),
        "platform_admin",
      );
      const admin = await opts.repo.getAdminById(row.admin_id);
      if (parentRevoked || !admin || admin.status !== "active" || !admin.is_platform_admin) {
        throw new AppError({ statusCode: 401, code: "OAUTH_INVALID_GRANT", message: "Authorization code is invalid or expired." });
      }

      const claims = {
        zolexora_id: admin.zolexora_id,
        role: admin.role,
        permissions: admin.permissions,
        is_platform_admin: true,
      };
      const customToken = opts.tokenService.mintAdminCustomToken(admin.id, claims, admin.email, {
        iatMs: Math.max(Date.now(), Number(row.parent_token_iat_ms) + 1),
      });
      // The login token lived only in MyAccount memory; retire it after the code exchange.
      await opts.repo.revokeToken(row.parent_token_jti, "single_token", "Admincore SSO code exchanged", admin.id);
      return {
        success: true,
        customToken,
        admin: { id: admin.id, email: admin.email, ...claims },
      };
    },
  );

  // 2. Public admin registration is forbidden.
  app.all(
    "/api/v1/auth/admin/signup",
    { schema: { description: "Public registration forbidden for platform admin tier", tags } },
    async () => {
      throw new AppError({
        statusCode: 403,
        code: "AUTH_ADMIN_SIGNUP_FORBIDDEN",
        message: "Platform Admin accounts cannot be created publicly.",
      });
    },
  );
}
