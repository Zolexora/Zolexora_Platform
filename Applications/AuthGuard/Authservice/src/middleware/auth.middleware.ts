import { FastifyRequest, FastifyReply } from "fastify";
import { IAuthRepository } from "../repositories/types.js";
import { TokenService, TokenPayload, NON_ACCESS_TYPES, AccountTypeClaim } from "../services/token.service.js";
import { AppError } from "../plugins/error-handler.js";
import { effectiveAdmincorePermissions } from "../rbac/admincore-permissions.js";

declare module "fastify" {
  interface FastifyRequest {
    user?: {
      uid: string;
      email?: string;
      zolexora_id?: string;
      display_name?: string;
      account_type?: AccountTypeClaim;
      role?: string;
      org_id?: string;
      org_uuid?: string;
      permissions?: string[];
      admincore_permissions?: string[];
      is_platform_admin?: boolean;
      product?: string;
      product_scope?: string;
      session_id?: string;
      mfa?: boolean;
    };
    tokenPayload?: TokenPayload;
  }
}

const unauthorized = (code: string, message: string) => new AppError({ statusCode: 401, code, message });

export function createAuthMiddleware(opts: { tokenService: TokenService; repo: IAuthRepository }) {
  return async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) throw unauthorized("AUTH_UNAUTHORIZED", "Missing token");

    const result = opts.tokenService.verifyAndDecode(token);
    if (result.expired) throw unauthorized("AUTH_TOKEN_EXPIRED", "Token expired");
    if (result.futureIat) throw unauthorized("AUTH_TOKEN_FUTURE_IAT", "Token issued in the future (clock skew exceeded)");
    if (!result.valid || !result.payload) throw unauthorized("AUTH_UNAUTHORIZED", "Invalid or forged token signature");

    const p = result.payload;
    if (p.type && NON_ACCESS_TYPES.includes(p.type)) throw unauthorized("AUTH_UNAUTHORIZED", "Not an access token");

    let platformAdminRole: string | undefined;
    let platformAdminPermissions: string[] | undefined;
    let activePlatformAdmin = false;
    if (p.type === "account") {
      if (!p.sid || !(await opts.repo.isSessionActive(p.sid))) {
        throw unauthorized("AUTH_TOKEN_REVOKED", "Session was invalidated");
      }
    } else {
      if (await opts.repo.isTokenRevoked(p.uid, p.jti, p.iat, p.iat_ms, p.type)) {
        throw unauthorized("AUTH_TOKEN_REVOKED", "Session was invalidated");
      }
      if (p.type === "platform_admin") {
        const admin = await opts.repo.getAdminById(p.uid);
        if (!admin || admin.status !== "active" || !admin.is_platform_admin) {
          throw unauthorized("AUTH_ADMIN_INACTIVE", "Platform administrator access is no longer active");
        }
        platformAdminRole = admin.role;
        platformAdminPermissions = admin.permissions;
        activePlatformAdmin = true;
      }
    }

    req.tokenPayload = p;
    req.user = {
      uid: p.uid,
      email: p.email,
      zolexora_id: p.zolexora_id,
      display_name: p.display_name,
      account_type: p.account_type,
      role: p.type === "platform_admin" ? platformAdminRole : p.role,
      org_id: p.org_id,
      org_uuid: p.org_uuid,
      permissions: p.type === "platform_admin" ? platformAdminPermissions : p.permissions,
      admincore_permissions: p.type === "platform_admin" && activePlatformAdmin
        ? effectiveAdmincorePermissions({
            is_platform_admin: true,
            role: platformAdminRole,
            permissions: platformAdminPermissions,
          })
        : undefined,
      is_platform_admin: p.type === "platform_admin" && activePlatformAdmin && p.is_platform_admin === true,
      product: p.product,
      product_scope: p.product_scope,
      session_id: p.sid,
      mfa: p.mfa === true,
    };
  };
}
