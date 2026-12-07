import { FastifyInstance } from "fastify";
import { IAuthRepository, RevocationType } from "../../repositories/types.js";
import { TokenService } from "../../services/token.service.js";
import { SecurityStore } from "../../stores/security.store.js";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { isFullPlatformAdmin } from "../../rbac/admincore-permissions.js";
import { forbidden } from "./request.js";

interface RevokeTokenBody {
  uid?: string;
  reason?: string;
  revocation_type?: RevocationType;
}

export async function sessionRoutes(
  app: FastifyInstance,
  opts: {
    repo: IAuthRepository;
    security: SecurityStore;
    tokenService: TokenService;
    accountMe: (accountId: string, product: string | null, hasMfa: boolean) => Promise<unknown>;
  },
) {
  const authenticate = createAuthMiddleware({ tokenService: opts.tokenService, repo: opts.repo });

  app.post<{ Body: RevokeTokenBody }>(
    "/api/v1/auth/tokens/revoke",
    {
      preHandler: [authenticate],
      schema: { description: "Log out current session, or invalidate all sessions of an account", tags: ["Session & Tokens"] },
    },
    async (req, reply) => {
      const body = req.body ?? {};
      const caller = req.user!;
      const p = req.tokenPayload!;

      if (p.type === "account") {
        const type: RevocationType = body.revocation_type === "single_token" ? "single_token" : "user_all_tokens";
        const targetUid = type === "single_token" ? caller.uid : body.uid || caller.uid;
        if (targetUid !== caller.uid && !isFullPlatformAdmin(caller)) {
          throw forbidden("Only platform admins can revoke other accounts' sessions.");
        }
        if (type === "single_token" && caller.session_id) {
          await opts.security.revokeSession(caller.session_id, body.reason || "logout", caller.uid);
        } else {
          await opts.security.revokeAccountSessions(targetUid, body.reason || "Session revocation");
        }
        return reply.status(200).send({
          success: true,
          uid: targetUid,
          revocation_type: type,
          revoked_at: new Date().toISOString(),
        });
      }

      const type: RevocationType = body.revocation_type === "single_token" ? "single_token" : "user_all_tokens";
      let target: string;
      if (type === "single_token") {
        target = p.jti;
      } else {
        target = body.uid || caller.uid;
        if (target !== caller.uid && !isFullPlatformAdmin(caller)) {
          throw forbidden("Only platform admins can revoke other users' sessions.");
        }
        // Allow platform admins to revoke any account's unified sessions too
        await opts.security.revokeAccountSessions(target, body.reason || "Admin revocation").catch(() => 0);
      }

      const result = await opts.repo.revokeToken(target, type, body.reason || "Session revocation", caller.uid);
      return reply.status(200).send({
        success: true,
        uid: type === "single_token" ? caller.uid : target,
        revocation_type: type,
        revoked_at: new Date(result.revoked_at).toISOString(),
      });
    },
  );

  app.get(
    "/api/v1/auth/me",
    { preHandler: [authenticate], schema: { description: "Introspect the active bearer token", tags: ["Session & Tokens"] } },
    async (req, reply) => {
      if (req.tokenPayload?.type === "account") {
        const payload = await opts.accountMe(req.user!.uid, req.user!.product ?? null, req.user!.mfa === true);
        return reply.status(200).send({ authenticated: true, ...(payload as object) });
      }
      return reply.status(200).send({ user: req.user, authenticated: true });
    },
  );
}
