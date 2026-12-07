import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { Pool } from "pg";
import { Resend } from "resend";
import { hashPasswordScrypt, verifyPasswordScrypt } from "@zolexora/utils";
import { normalizeEmail, validatePassword } from "@zolexora/utils/validation";
import { createPostgresAuthStore } from "./postgres";
import type { StoredZolexoraUser, ZolexoraAuthOptions, ZolexoraUser } from "./types";
import { generateZolexoraId, isValidZolexoraId, normalizeZolexoraId } from "./zolexora-id";

export type { EmailOtpResult, StoredZolexoraUser, ZolexoraAuthOptions, ZolexoraAuthStore, ZolexoraTokenPurpose, ZolexoraUser } from "./types";
export { createPostgresAuthStore } from "./postgres";
export { generateZolexoraId, isValidZolexoraId, normalizeZolexoraId } from "./zolexora-id";

const TOKEN_BYTES = 32;
const DEFAULT_VERIFY_TTL = 24 * 60 * 60 * 1000;
const DEFAULT_RESET_TTL = 60 * 60 * 1000;
const DEFAULT_SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
type EmailTransport =
  | { kind: "admincore"; url: string; productKey: string }
  | { kind: "resend"; client: Resend; from: string };

function publicUser(user: StoredZolexoraUser): ZolexoraUser {
  return { id: user.id, zolexoraId: user.zolexoraId, email: user.email, emailVerifiedAt: user.emailVerifiedAt };
}

function digestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  if (!/^scrypt\$32768\$8\$3\$[a-f0-9]{32}\$[a-f0-9]{128}$/i.test(encodedHash)) return false;
  return verifyPasswordScrypt(password, encodedHash);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export function createZolexoraAuth(options: ZolexoraAuthOptions = {}) {
  const databaseUrl = options.databaseUrl ?? process.env.ZOLEXORA_AUTHENTICATION_DATABASE_URL;
  if (!options.store && !databaseUrl) throw new Error("Set ZOLEXORA_AUTHENTICATION_DATABASE_URL.");

  const admincoreUrl = options.admincoreEmailRouterUrl ?? process.env.ADMINCORE_EMAIL_ROUTER_URL;
  const admincoreProductKey = options.admincoreEmailProductKey ?? process.env.ADMINCORE_EMAIL_PRODUCT_KEY;
  if (Boolean(admincoreUrl) !== Boolean(admincoreProductKey)) {
    throw new Error("Set both ADMINCORE_EMAIL_ROUTER_URL and ADMINCORE_EMAIL_PRODUCT_KEY.");
  }
  let emailTransport: EmailTransport;
  if (admincoreUrl && admincoreProductKey) {
    let parsedEmailUrl: URL;
    try {
      parsedEmailUrl = new URL(admincoreUrl);
    } catch {
      throw new Error("ADMINCORE_EMAIL_ROUTER_URL must be the secure /api/email/dispatch URL.");
    }
    const host = parsedEmailUrl.hostname.toLowerCase();
    const loopback = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(host) || host.endsWith(".localhost");
    const localHttp = process.env.NODE_ENV === "development" && parsedEmailUrl.protocol === "http:" && loopback;
    if ((!localHttp && parsedEmailUrl.protocol !== "https:") || parsedEmailUrl.pathname !== "/api/email/dispatch" ||
        parsedEmailUrl.username || parsedEmailUrl.password || parsedEmailUrl.search || parsedEmailUrl.hash) {
      throw new Error("ADMINCORE_EMAIL_ROUTER_URL must be the HTTPS /api/email/dispatch URL (HTTP loopback only in development).");
    }
    emailTransport = { kind: "admincore", url: parsedEmailUrl.toString(), productKey: admincoreProductKey };
  } else {
    const resendApiKey = options.resendApiKey ?? process.env.ZOLEXORA_PRODUCTION_RESEND_API_KEY;
    const from = options.from ?? process.env.AUTH_FROM_EMAIL;
    if (!resendApiKey || !from) {
      throw new Error("Configure the Admincore email pair or both ZOLEXORA_PRODUCTION_RESEND_API_KEY and AUTH_FROM_EMAIL in Infisical.");
    }
    emailTransport = { kind: "resend", client: new Resend(resendApiKey), from };
  }

  const configuredAppUrl = options.appUrl ?? process.env.AUTH_APP_URL ?? "https://auth.zolexora.com";
  const appUrl = new URL(configuredAppUrl);
  if (appUrl.protocol !== "https:" && appUrl.hostname !== "localhost" && appUrl.hostname !== "127.0.0.1") {
    throw new Error("appUrl must use HTTPS.");
  }
  const maxConnections = options.maxDbConnections ?? 5;
  if (!Number.isInteger(maxConnections) || maxConnections < 1) throw new Error("maxDbConnections must be a positive integer.");
  const pool = options.store ? null : (() => {
    const parsed = new URL(databaseUrl!);
    const isSsl = parsed.searchParams.get("sslmode") === "require" || parsed.hostname.includes("supabase.com") || parsed.hostname.includes("render.com") || parsed.hostname.includes("neon.tech");
    const caCert = process.env.DATABASE_CA_CERT || process.env.PG_CA_CERT;
    return new Pool({
      host: parsed.hostname,
      port: Number(parsed.port) || 5432,
      database: parsed.pathname.replace(/^\//, "") || "postgres",
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      max: maxConnections,
      ssl: isSsl
        ? {
            rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false",
            ...(caCert ? { ca: caCert } : {}),
          }
        : undefined,
    });
  })();
  const store = options.store ?? createPostgresAuthStore(pool!);
  const verificationTtl = options.verificationTokenTtlMs ?? DEFAULT_VERIFY_TTL;
  const resetTtl = options.passwordResetTokenTtlMs ?? DEFAULT_RESET_TTL;
  const sessionTtl = options.sessionTtlMs ?? DEFAULT_SESSION_TTL;

  function generateOtp(): string {
    return randomInt(0, 1000000).toString().padStart(6, "0");
  }

  async function sendLink(user: StoredZolexoraUser, purpose: "verify-email" | "reset-password", ttl: number) {
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const otp = purpose === "verify-email" ? generateOtp() : null;

    // Save magic link token
    await store.createToken({
      userId: user.id,
      tokenHash: digestToken(token),
      purpose,
      expiresAt: new Date(Date.now() + ttl),
    });

    // Store the OTP separately so failed guesses can be counted atomically per account.
    if (otp) {
      await store.saveEmailOtp({
        userId: user.id,
        tokenHash: digestToken(`${user.id}:${otp}`),
        expiresAt: new Date(Date.now() + Math.min(ttl, 15 * 60 * 1000)), // 15 min OTP TTL
      });
    }

    const path = purpose === "verify-email" ? options.verificationPath ?? "/verify-email" : options.passwordResetPath ?? "/reset-password";
    const link = new URL(path, appUrl);
    link.searchParams.set("token", token);
    const subject = purpose === "verify-email" ? "Verify your Zolexora email" : "Reset your Zolexora password";
    const action = purpose === "verify-email" ? "Verify email" : "Reset password";

    const otpHtml = otp ? `
      <div style="margin: 24px 0; padding: 16px; background-color: #f4f4f5; border-radius: 8px; text-align: center;">
        <p style="margin: 0 0 8px 0; font-size: 14px; color: #71717a;">Your 6-digit Verification Code:</p>
        <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #18181b; font-family: monospace;">${otp}</span>
        <p style="margin: 8px 0 0 0; font-size: 12px; color: #a1a1aa;">Valid for 15 minutes</p>
      </div>
      <p style="text-align: center; color: #71717a; font-size: 14px;">— OR —</p>
    ` : "";

    const html = `
        <div style="font-family: sans-serif; max-width: 500px; margin: 0 auto;">
          <h2>${subject}</h2>
          <p>Your Zolexora ID: <strong>${escapeHtml(user.zolexoraId)}</strong></p>
          ${otpHtml}
          <p>Click below to verify via direct link:</p>
          <p><a href="${escapeHtml(link.toString())}" style="display: inline-block; padding: 10px 20px; background-color: #4f46e5; color: #fff; text-decoration: none; border-radius: 6px;">${action}</a></p>
          <p style="font-size: 12px; color: #71717a; margin-top: 24px;">If you did not request this, please ignore this email.</p>
        </div>
      `;
    const text = [
      subject,
      `Your Zolexora ID: ${user.zolexoraId}`,
      otp ? `Your 6-digit verification code is ${otp}. It is valid for 15 minutes.` : "",
      `${action}: ${link.toString()}`,
      "If you did not request this, please ignore this email.",
    ].filter(Boolean).join("\n\n");

    if (emailTransport.kind === "admincore") {
      const emailPayload = {
        product: "launchpad",
        to: [user.email],
        subject,
        html_content: html,
        text_content: text,
      };
      const idempotencyKey = createHmac("sha256", emailTransport.productKey)
        .update(JSON.stringify(emailPayload))
        .digest("hex");
      let response: Response;
      try {
        response = await fetch(emailTransport.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Product-Key": emailTransport.productKey,
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify(emailPayload),
          redirect: "error",
          signal: AbortSignal.timeout(35_000),
        });
      } catch {
        throw new Error("Could not confirm authentication email delivery.");
      }
      const result = response.ok
        ? await response.json().catch(() => null) as { success?: unknown; status?: unknown } | null
        : null;
      if (!response.ok || result?.success !== true || result.status !== "sent") {
        throw new Error("Could not confirm authentication email delivery.");
      }
      return;
    }

    const { error } = await emailTransport.client.emails.send({
      from: emailTransport.from,
      to: [user.email],
      subject,
      html,
    }, { idempotencyKey: `${purpose}/${user.id}/${digestToken(token).slice(0, 24)}` });
    if (error) throw new Error("Could not send authentication email.");
  }

  return {
    async signUp(email: string, password: string): Promise<ZolexoraUser> {
      const zolexoraId = generateZolexoraId();
      const user = await store.createUser({
        email: normalizeEmail(email),
        passwordHash: await hashPasswordScrypt(password),
        zolexoraId,
      });
      await sendLink(user, "verify-email", verificationTtl);
      return publicUser(user);
    },

    async verifyEmail(token: string): Promise<void> {
      const userId = await store.consumeToken({ tokenHash: digestToken(token), purpose: "verify-email", now: new Date() });
      if (!userId) throw new Error("Verification link is invalid or expired.");
      await store.setEmailVerified(userId, new Date());
    },

    async verifyEmailOtp(email: string, otp: string): Promise<void> {
      const normalized = normalizeEmail(email);
      const user = await store.findUserByEmail(normalized);
      if (!user) throw new Error("No account found with this email.");
      const cleanOtp = otp.trim();
      const result = await store.verifyEmailOtp({
        userId: user.id,
        tokenHash: digestToken(`${user.id}:${cleanOtp}`),
        now: new Date(),
        maxAttempts: 5,
      });
      if (result === "locked") throw new Error("Too many invalid codes. Request a new verification email.");
      if (result !== "verified") throw new Error("Invalid or expired 6-digit OTP code.");
    },

    async resendVerification(email: string): Promise<void> {
      const user = await store.findUserByEmail(normalizeEmail(email));
      if (user && !user.emailVerifiedAt) await sendLink(user, "verify-email", verificationTtl);
    },

    async signIn(email: string, password: string): Promise<{ user: ZolexoraUser; sessionToken: string; expiresAt: Date }> {
      const user = await store.findUserByEmail(normalizeEmail(email));
      if (!user || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) throw new Error("Invalid email or password.");
      if (!user.emailVerifiedAt) throw new Error("Verify your email before signing in.");
      const sessionToken = randomBytes(TOKEN_BYTES).toString("base64url");
      const expiresAt = new Date(Date.now() + sessionTtl);
      await store.createSession({ userId: user.id, tokenHash: digestToken(sessionToken), expiresAt });
      return { user: publicUser(user), sessionToken, expiresAt };
    },

    async getUser(sessionToken: string): Promise<ZolexoraUser | null> {
      const user = await store.findUserBySession({ tokenHash: digestToken(sessionToken), now: new Date() });
      return user ? publicUser(user) : null;
    },

    async getUserByZolexoraId(zolexoraId: string): Promise<ZolexoraUser | null> {
      if (!store.findUserByZolexoraId) return null;
      const user = await store.findUserByZolexoraId(zolexoraId);
      return user ? publicUser(user) : null;
    },

    async signOut(sessionToken: string): Promise<void> {
      await store.deleteSession(digestToken(sessionToken));
    },

    async requestPasswordReset(email: string): Promise<void> {
      const user = await store.findUserByEmail(normalizeEmail(email));
      if (user) await sendLink(user, "reset-password", resetTtl);
    },

    async resetPassword(token: string, newPassword: string): Promise<void> {
      validatePassword(newPassword);
      const userId = await store.consumeToken({ tokenHash: digestToken(token), purpose: "reset-password", now: new Date() });
      if (!userId) throw new Error("Password reset link is invalid or expired.");
      await store.updatePassword(userId, await hashPasswordScrypt(newPassword));
    },

    async close(): Promise<void> {
      await pool?.end();
    },
  };
}
