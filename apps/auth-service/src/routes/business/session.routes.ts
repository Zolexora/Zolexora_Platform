import { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { matchTotp, newTotpSecret, otpauthUrl } from "../../services/totp.service.js";
import { audit, BusinessDeps, checkMfaCode, conflict, denied, mfaError, notFound, badRequest, parse } from "./context.js";

export async function businessSessionRoutes(app: FastifyInstance, d: BusinessDeps) {
  const authenticate = createAuthMiddleware({ tokenService: d.tokens, repo: d.repo });
  const pre = { preHandler: [authenticate] };

  const accountSession = (req: FastifyRequest) => {
    const u = req.user!;
    if (req.tokenPayload?.type !== "account" || !u.session_id) throw denied("Use an active Zolexora account session.");
    return { accountId: u.uid, sessionId: u.session_id };
  };

  app.get("/.well-known/jwks.json", async (_req, reply) => {
    reply.header("Cache-Control", "public, max-age=300");
    return d.tokens.jwks();
  });

  app.post("/api/v1/auth/token/refresh", async (req) => {
    const { refresh_token } = (req.body ?? {}) as { refresh_token?: unknown };
    return { success: true, ...(await d.sessions.refresh(refresh_token)) };
  });

  app.post<{ Body: { all_sessions?: boolean } }>("/api/v1/auth/session/logout", pre, async (req) => {
    const { accountId, sessionId } = accountSession(req);
    if (req.body?.all_sessions) {
      await d.security.revokeAccountSessions(accountId, "logout_all");
    } else {
      await d.security.revokeSession(sessionId, "logout", accountId);
    }
    return { success: true };
  });

  app.get("/api/v1/auth/sessions", pre, async (req) => {
    const { accountId, sessionId } = accountSession(req);
    const rows = await d.security.listSessions(accountId);
    return {
      success: true,
      sessions: rows.map((s) => ({
        id: s.id,
        product: s.product,
        user_agent: s.user_agent,
        ip: s.ip,
        created_at: s.created_at,
        last_used_at: s.last_used_at,
        mfa: !!s.mfa_at,
        current: s.id === sessionId,
      })),
    };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/auth/sessions/:id", pre, async (req) => {
    const { accountId } = accountSession(req);
    if (!(await d.security.revokeSession(req.params.id, "signed_out_by_user", accountId))) throw notFound("Session not found.");
    return { success: true };
  });

  app.post("/api/v1/auth/sessions/revoke-others", pre, async (req) => {
    const { accountId, sessionId } = accountSession(req);
    return { success: true, revoked: await d.security.revokeAccountSessions(accountId, "signed_out_by_user", sessionId) };
  });

  app.get("/api/v1/auth/login-history", pre, async (req) => {
    const { accountId } = accountSession(req);
    return { success: true, attempts: await d.security.loginHistory(accountId) };
  });

  // ── Authenticator App (TOTP MFA) ──────────────────────────────────────────
  const mfaAccount = (req: FastifyRequest) => {
    if (req.tokenPayload?.type !== "account") throw denied("Not available for this account.");
    return req.user!.uid;
  };

  app.post("/api/v1/auth/mfa/setup", pre, async (req) => {
    const accountId = mfaAccount(req);
    const f = await d.security.getFactor(accountId);
    if (f?.confirmed_at) throw conflict("An authenticator is already set up. Remove it first to set up a new one.", "AUTH_MFA_EXISTS");
    const secret = newTotpSecret();
    await d.security.startFactor(accountId, d.cipher.encrypt(secret));
    const account = req.user!.zolexora_id ?? req.user!.email ?? "account";
    return { success: true, secret, otpauth_url: otpauthUrl(secret, account) };
  });

  app.post("/api/v1/auth/mfa/confirm", pre, async (req) => {
    const accountId = mfaAccount(req);
    const { code } = parse(z.object({ code: z.string() }).strict(), req.body);
    const f = await d.security.getFactor(accountId);
    if (!f) throw badRequest("Start the setup first.", "AUTH_MFA_NOT_STARTED");
    if (f.confirmed_at) throw conflict("Already set up.", "AUTH_MFA_EXISTS");
    const step = matchTotp(d.cipher.decrypt(f.secret_encrypted), code);
    if (step === null || !(await d.security.useStep(f.id, step, true))) throw mfaError("AUTH_MFA_INVALID", "That code is not valid.");
    if (req.user!.session_id) await d.security.markMfa(req.user!.session_id);
    await audit(d, req, accountId, "mfa.enabled", null);
    return { success: true };
  });

  app.delete("/api/v1/auth/mfa", pre, async (req) => {
    const accountId = mfaAccount(req);
    const { code } = parse(z.object({ code: z.string() }).strict(), req.body);
    const r = await checkMfaCode(d, accountId, code);
    if (r === "not_enrolled") throw notFound("No authenticator is set up.");
    if (r !== "ok") throw mfaError("AUTH_MFA_INVALID", "That code is not valid.");
    await d.security.deleteFactor(accountId);
    await audit(d, req, accountId, "mfa.disabled", null);
    return { success: true };
  });
}
