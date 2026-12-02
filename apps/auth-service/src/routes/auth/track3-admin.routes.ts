import { FastifyInstance } from "fastify";
import { verifyPassword } from "@zolexora/utils";
import { IAuthRepository } from "../../repositories/types.js";
import { TurnstileService } from "../../services/turnstile.service.js";
import { LockoutService } from "../../services/lockout.service.js";
import { TokenService } from "../../services/token.service.js";
import { AppError } from "../../plugins/error-handler.js";
import { assertPasswordSize, getRemoteIp, getTurnstileToken } from "./request.js";

interface AdminLoginBody {
  username_or_email?: string;
  email?: string;
  username?: string;
  password?: string;
  turnstile_token?: string;
}

export async function track3AdminRoutes(
  app: FastifyInstance,
  opts: { repo: IAuthRepository; turnstile: TurnstileService; lockout: LockoutService; tokenService: TokenService },
) {
  const tags = ["Track 2: Platform Admin"];

  // 1. Platform admin login (DB-backed lockout across replicas)
  app.post<{ Body: AdminLoginBody }>(
    "/api/v1/auth/admin/login",
    { schema: { description: "Platform Admin internal login", tags } },
    async (req, reply) => {
      const body = req.body ?? {};
      const ip = getRemoteIp(req);
      await opts.turnstile.verifyToken(getTurnstileToken(req), {
        remoteIp: ip,
        expectedAction: "track3-admin-login",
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
