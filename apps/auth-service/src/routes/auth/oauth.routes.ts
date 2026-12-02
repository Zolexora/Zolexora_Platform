import { createHash, timingSafeEqual } from "node:crypto";
import { FastifyInstance } from "fastify";
import { z } from "zod";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { AppError } from "../../plugins/error-handler.js";
import { CONSTANTS } from "../../config/constants.js";
import { AccountSessionService } from "../../services/account-session.service.js";
import { CipherService } from "../../services/cipher.service.js";
import { IAuthRepository } from "../../repositories/types.js";
import { TokenService } from "../../services/token.service.js";
import { SecurityStore } from "../../stores/security.store.js";
import { clientInfo, parse } from "../business/context.js";

function s256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Central OAuth2 + PKCE routes used by myaccount.zolexora.com so every product app
 * redirects to myaccount for central SSO and exchanges an authorization code here.
 */
export async function oauthRoutes(
  app: FastifyInstance,
  opts: {
    repo: IAuthRepository;
    security: SecurityStore;
    sessions: AccountSessionService;
    tokenService: TokenService;
    cipher: CipherService;
    allowedRedirectOrigins: string[];
  },
) {
  const authenticate = createAuthMiddleware({ tokenService: opts.tokenService, repo: opts.repo });
  const allowedOrigins = new Set(
    opts.allowedRedirectOrigins.map((u) => {
      try {
        return new URL(u).origin;
      } catch {
        return u.replace(/\/+$/, "");
      }
    }),
  );

  const assertAllowedRedirect = (rawUrl: string): string => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new AppError({ statusCode: 400, code: "OAUTH_INVALID_REDIRECT_URI", message: "Invalid redirect_uri." });
    }
    if (!allowedOrigins.has(parsed.origin)) {
      throw new AppError({ statusCode: 400, code: "OAUTH_REDIRECT_FORBIDDEN", message: "redirect_uri origin is not allowed." });
    }
    return parsed.toString();
  };

  /** Mint a short-lived PKCE authorization code for a product on behalf of the signed-in account. */
  app.post(
    "/api/v1/oauth/authorize",
    {
      preHandler: [authenticate],
      schema: { description: "Issue a short-lived OAuth2 PKCE authorization code from central SSO", tags: ["OAuth2 SSO"] },
    },
    async (req) => {
      if (req.tokenPayload?.type !== "account" || !req.user?.session_id) {
        throw new AppError({ statusCode: 403, code: "AUTH_FORBIDDEN", message: "Sign in with a Zolexora account first." });
      }
      const b = parse(
        z.object({
          product: z.string().trim().min(2).max(40),
          redirect_uri: z.string().url().max(1000),
          code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, "PKCE S256 code_challenge required"),
          code_challenge_method: z.literal("S256").default("S256"),
        }).strict(),
        req.body,
      );

      const redirectUri = assertAllowedRedirect(b.redirect_uri);
      const account = await opts.repo.getAccountById(req.user.uid);
      if (!account || account.status !== "active") {
        throw new AppError({ statusCode: 403, code: "AUTH_ACCOUNT_DISABLED", message: "Account is not active." });
      }
      // Enforces member product_scope isolation before issuing a code!
      const effectiveProduct = opts.sessions.enforceScope(account, b.product) ?? b.product.trim().toLowerCase();

      const code = CipherService.token();
      const parentSession = await opts.security.getSession(req.user.session_id);
      await opts.security.createOAuthCode({
        code_hash: opts.cipher.hash(`oauth:${code}`),
        account_id: account.id,
        parent_session_id: req.user.session_id,
        product: effectiveProduct,
        redirect_uri: redirectUri,
        code_challenge: b.code_challenge,
        mfa_at: parentSession?.mfa_at ?? null,
        expires_at: new Date(Date.now() + CONSTANTS.BUSINESS.OAUTH_CODE_TTL_SECONDS * 1000),
      });

      return { success: true, code, expires_in: CONSTANTS.BUSINESS.OAUTH_CODE_TTL_SECONDS };
    },
  );

  /** Exchange a PKCE authorization code (or refresh token) for an ES256 access + refresh session. */
  app.post(
    "/api/v1/oauth/token",
    { schema: { description: "Exchange PKCE authorization code or refresh token for product session", tags: ["OAuth2 SSO"] } },
    async (req) => {
      const b = parse(
        z.object({
          grant_type: z.enum(["authorization_code", "refresh_token"]),
          code: z.string().min(10).max(300).optional(),
          code_verifier: z.string().min(43).max(128).optional(),
          redirect_uri: z.string().url().max(1000).optional(),
          refresh_token: z.string().min(20).max(200).optional(),
        }).strict(),
        req.body,
      );

      if (b.grant_type === "refresh_token") {
        return { success: true, ...(await opts.sessions.refresh(b.refresh_token)) };
      }

      if (!b.code || !b.code_verifier || !b.redirect_uri) {
        throw new AppError({
          statusCode: 400,
          code: "OAUTH_INVALID_REQUEST",
          message: "code, code_verifier, and redirect_uri are required.",
        });
      }

      const row = await opts.security.consumeOAuthCode(opts.cipher.hash(`oauth:${b.code}`));
      if (!row || row.redirect_uri !== b.redirect_uri || !safeEqual(s256Challenge(b.code_verifier), row.code_challenge)) {
        throw new AppError({ statusCode: 401, code: "OAUTH_INVALID_GRANT", message: "Authorization code is invalid or expired." });
      }
      if (row.parent_session_id && !(await opts.security.isSessionActive(row.parent_session_id))) {
        throw new AppError({ statusCode: 401, code: "AUTH_TOKEN_REVOKED", message: "Parent SSO session was revoked." });
      }

      const session = await opts.sessions.open(row.account_id, row.product, {
        ...clientInfo(req),
        mfa: !!row.mfa_at,
        supersede: "product",
      });
      return { success: true, ...session };
    },
  );
}
