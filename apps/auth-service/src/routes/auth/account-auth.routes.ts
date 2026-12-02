import { FastifyInstance, FastifyRequest } from "fastify";
import {
  formatZolexoraHandle,
  isReservedZolexoraHandle,
  ZOLEXORA_HANDLE_REGEX,
  verifyPassword,
  hashPassword,
} from "@zolexora/utils";
import { AccountRecord, IAuthRepository } from "../../repositories/types.js";
import { SecurityStore } from "../../stores/security.store.js";
import { TurnstileService } from "../../services/turnstile.service.js";
import { LockoutService } from "../../services/lockout.service.js";
import { RateLimitService } from "../../services/rate-limit.service.js";
import { TokenService } from "../../services/token.service.js";
import { OtpService } from "../../services/otp.service.js";
import { MailService } from "../../services/mail.service.js";
import { FirebaseService } from "../../services/firebase.service.js";
import { SignupFacts, SignupTicketService } from "../../services/signup-ticket.service.js";
import { AccountSessionService } from "../../services/account-session.service.js";
import { PwnedPasswordService } from "../../services/pwned.service.js";
import { CONSTANTS } from "../../config/constants.js";
import { AppError } from "../../plugins/error-handler.js";
import { assertPasswordSize, getRemoteIp, getTurnstileToken, hashNewPassword } from "./request.js";
import { clientInfo } from "../business/context.js";
import { matchTotp } from "../../services/totp.service.js";
import { CipherService } from "../../services/cipher.service.js";

/*
 * Track 1 Unified Auth (Personal 'user', Business 'organisation', and Scoped 'member'):
 *
 *   Google: POST /google ─ existing (user|organisation) ─▶ session (or MFA step)
 *                        └ new ─▶ phone ─▶ choose account_type (user|organisation)
 *                                   + custom zolexora_id + name/legal_name + password ─▶ session
 *
 *   Email / Phone / Zolexora ID:
 *     POST /identify ─ found ─▶ POST /login (+ optional MFA) ─▶ direct session
 *                    └ not found ─▶ email OTP + mobile verification
 *                                ─▶ choose account_type + custom zolexora_id + name/legal_name + password ─▶ session
 */

type Next = "verify_email" | "verify_phone" | "account_setup";

const E164 = /^\+[1-9]\d{7,14}$/;
const normEmail = (email: unknown) => (typeof email === "string" ? email.toLowerCase().trim() : "");
const normPhone = (phone: unknown) => (typeof phone === "string" ? phone.replace(/[\s\-()]/g, "") : "");
const isEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
const isHandleLike = (v: string) => v.toLowerCase().endsWith("@zolexora.com");

const badRequest = (code: string, message: string) => new AppError({ statusCode: 400, code, message });
const conflict = (code: string, message: string) => new AppError({ statusCode: 409, code, message });
const invalidCredentials = () =>
  new AppError({ statusCode: 401, code: "AUTH_INVALID_CREDENTIALS", message: "Invalid credentials provided." });

export async function accountAuthRoutes(
  app: FastifyInstance,
  opts: {
    repo: IAuthRepository;
    security: SecurityStore;
    sessions: AccountSessionService;
    cipher: CipherService;
    turnstile: TurnstileService;
    rateLimiter: RateLimitService;
    lockout: LockoutService;
    pwned: PwnedPasswordService;
    tokenService: TokenService;
    otp: OtpService;
    mail: MailService;
    firebase: FirebaseService;
    tickets: SignupTicketService;
    mobileVerificationRequired: boolean;
  },
) {
  const { repo, security, sessions, cipher, rateLimiter, lockout, pwned, tokenService, otp, mail, firebase, tickets } = opts;
  const tags = ["Track 1: Unified Identity"];
  const dummyHashPromise = hashPassword("zolexora-timing-equaliser", "scrypt");

  const turnstile = (req: FastifyRequest, action: string) =>
    opts.turnstile.verifyToken(getTurnstileToken(req), { remoteIp: getRemoteIp(req), expectedAction: action });
  const limitIp = (req: FastifyRequest) => rateLimiter.checkAllowed(`ip:${getRemoteIp(req)}`);

  const throttleOtp = (email: string) => {
    rateLimiter.checkAllowed(`otp:${email}`);
    rateLimiter.recordFailure(`otp:${email}`);
  };

  const sendSignupCode = async (email: string) => {
    throttleOtp(email);
    await mail.sendOtp(email, await otp.issue(email, "signup"), "signup", otp.ttlSeconds);
  };

  const nextStep = (f: SignupFacts): Next => {
    if (!f.email) return "verify_email";
    if (!f.phone_number) return "verify_phone";
    return "account_setup";
  };

  const step = async (facts: SignupFacts) => ({
    success: true,
    next: nextStep(facts),
    signup_token: await tickets.issue(facts),
    email: facts.email ?? null,
    phone_number: facts.phone_number ?? null,
  });

  const optionalTicket = (token: unknown) =>
    token === undefined || token === null || token === "" ? null : tickets.read(token);

  const resolveProduct = (req: FastifyRequest, bodyProduct?: string) =>
    (req.headers["x-target-product"] as string | undefined) || bodyProduct || null;

  const completeLogin = async (
    req: FastifyRequest,
    account: AccountRecord,
    targetProductRaw: string | null,
    mfaCode?: string,
  ) => {
    if (account.status !== "active") {
      throw new AppError({ statusCode: 403, code: "AUTH_ACCOUNT_DISABLED", message: "Account is not active." });
    }
    const effectiveProduct = sessions.enforceScope(account, targetProductRaw);
    const factor = await security.getFactor(account.id);
    let mfa = false;
    if (factor?.confirmed_at) {
      const mfaKeys = [`mfa:${account.id}`];
      await lockout.check(mfaKeys);
      if (!mfaCode) {
        const mfa_ticket = tokenService.signJwt(
          { uid: account.id, product: effectiveProduct ?? undefined, type: "mfa_ticket" },
          CONSTANTS.BUSINESS.TICKET_TTL_SECONDS,
        );
        return { success: true, mfa_required: true, mfa_ticket };
      }
      const matchedStep = matchTotp(cipher.decrypt(factor.secret_encrypted), mfaCode);
      if (matchedStep === null || !(await security.useStep(factor.id, matchedStep, false))) {
        await lockout.failure(mfaKeys, getRemoteIp(req));
        throw new AppError({ statusCode: 401, code: "AUTH_MFA_INVALID", message: "That authenticator code is not valid." });
      }
      await lockout.success(mfaKeys, getRemoteIp(req));
      mfa = true;
    }
    const opened = await sessions.open(account.id, effectiveProduct, { ...clientInfo(req), mfa, supersede: "all" });
    return {
      success: true,
      next: "done" as const,
      ...opened,
      user: opened.account,
    };
  };

  // Config
  app.get("/api/v1/auth/public/config", { schema: { description: "Unified sign-in configuration", tags } }, async () => ({
    mobile_verification_required: opts.mobileVerificationRequired,
    phone_number_verification: firebase.pnvEnabled ? "pnv_or_sms" : "sms",
    account_types: ["user", "organisation"],
  }));

  // Live Zolexora handle availability check (<userid>@zolexora.com)
  app.get<{ Querystring: { handle?: string; userid?: string } }>(
    "/api/v1/auth/handle-available",
    { schema: { description: "Check whether a custom @zolexora.com handle is valid and available", tags } },
    async (req) => {
      const raw = (req.query.handle ?? req.query.userid ?? "").trim();
      if (!raw) return { available: false, reason: "Enter a Zolexora ID." };
      let formatted: string;
      try {
        formatted = formatZolexoraHandle(raw);
      } catch (err: any) {
        return { available: false, reason: err?.message || "Invalid Zolexora ID format." };
      }
      if (isReservedZolexoraHandle(formatted)) {
        return { available: false, zolexora_id: formatted, reason: "This handle is reserved." };
      }
      const taken = await repo.isZolexoraIdTaken(formatted);
      return {
        available: !taken,
        zolexora_id: formatted,
        ...(taken ? { reason: "This Zolexora ID is already taken." } : {}),
      };
    },
  );

  // 1. Identify: email / phone / zolexora_id -> found => password login, not found => signup flow
  const identifyHandler = async (req: FastifyRequest<{ Body: { email?: string; phone_number?: string; zolexora_id?: string; identifier?: string; turnstile_token?: string } }>) => {
    await turnstile(req, "track1-public-continue");
    limitIp(req);
    const body = req.body ?? {};
    const raw = (body.identifier ?? body.email ?? body.phone_number ?? body.zolexora_id ?? "").trim();
    if (!raw) throw badRequest("AUTH_IDENTIFIER_REQUIRED", "Enter your email, phone number, or Zolexora ID.");

    if (body.zolexora_id !== undefined || isHandleLike(raw)) {
      const clean = raw.toLowerCase();
      if (!ZOLEXORA_HANDLE_REGEX.test(clean)) {
        throw badRequest("AUTH_INVALID_ID_FORMAT", "Enter a valid Zolexora ID like abc@zolexora.com.");
      }
      const found = await repo.getAccountByZolexoraId(clean);
      if (!found) {
        throw new AppError({ statusCode: 404, code: "AUTH_ACCOUNT_NOT_FOUND", message: "No account found with that Zolexora ID." });
      }
      return { success: true, exists: true, next: "password", account_type: found.account_type };
    }

    if (body.email !== undefined || (raw.includes("@") && !isHandleLike(raw))) {
      const email = normEmail(body.email ?? raw);
      if (!isEmail(email)) throw badRequest("AUTH_INVALID_EMAIL", "Enter a valid email address.");
      const found = await repo.getAccountByEmail(email);
      if (found) return { success: true, exists: true, next: "password", account_type: found.account_type };
      await sendSignupCode(email);
      return { success: true, exists: false, next: "verify_email" };
    }

    const phone = normPhone(body.phone_number ?? raw);
    if (!E164.test(phone)) throw badRequest("AUTH_INVALID_PHONE", "Enter the phone number in international format, e.g. +919876543210.");
    const found = await repo.getAccountByPhone(phone);
    if (found) return { success: true, exists: true, next: "password", account_type: found.account_type };
    return { success: true, exists: false, next: "verify_phone" };
  };
  app.post("/api/v1/auth/public/identify", { schema: { description: "Identify email, phone, or Zolexora ID", tags } }, identifyHandler);
  app.post("/api/v1/auth/identify", { schema: { description: "Identify email, phone, or Zolexora ID", tags } }, identifyHandler);

  // 2. Continue with Google
  const googleHandler = async (req: FastifyRequest<{ Body: { id_token?: string; product?: string; turnstile_token?: string } }>) => {
    await turnstile(req, "track1-public-continue");
    limitIp(req);
    const identity = await firebase.verifyIdToken(req.body?.id_token);
    if (identity.provider !== "google.com" || !identity.email || !identity.emailVerified) {
      throw badRequest("AUTH_GOOGLE_TOKEN_REQUIRED", "A Google sign-in with a verified email is required.");
    }

    const existing = (await repo.getAccountByFirebaseUid(identity.uid)) ?? (await repo.getAccountByEmail(identity.email));
    if (existing) {
      if (existing.account_type === "member") {
        throw new AppError({
          statusCode: 403,
          code: "AUTH_MEMBER_PASSWORD_REQUIRED",
          message: "Organisation member accounts sign in with email, phone, or Zolexora ID and password.",
        });
      }
      if (!existing.firebase_uid) await repo.linkFirebaseUid(existing.id, identity.uid);
      return completeLogin(req, existing, resolveProduct(req, req.body?.product));
    }
    return {
      ...(await step({ started_with: "google", email: identity.email, firebase_uid: identity.uid })),
      suggested_name: identity.name ?? null,
    };
  };
  app.post("/api/v1/auth/public/google", { schema: { description: "Exchange Firebase Google ID token", tags } }, googleHandler);
  app.post("/api/v1/auth/google", { schema: { description: "Exchange Firebase Google ID token", tags } }, googleHandler);

  // 3a. Send email OTP during phone-first signup
  app.post<{ Body: { signup_token?: string; email?: string } }>(
    "/api/v1/auth/public/signup/email/send",
    { schema: { description: "Email verification code during signup", tags } },
    async (req) => {
      limitIp(req);
      const facts = await tickets.read(req.body?.signup_token);
      if (facts.email) throw badRequest("AUTH_SIGNUP_STEP_DONE", "Email is already verified.");
      const email = normEmail(req.body?.email);
      if (!isEmail(email)) throw badRequest("AUTH_INVALID_EMAIL", "Enter a valid email address.");
      if (isHandleLike(email)) throw badRequest("AUTH_INVALID_EMAIL", "Enter your personal or work email (not a @zolexora.com handle).");
      if (await repo.getAccountByEmail(email)) {
        throw conflict("AUTH_EMAIL_IN_USE", "This email already has an account. Sign in with it instead.");
      }
      await sendSignupCode(email);
      return { success: true, next: "verify_email" };
    },
  );

  // 3b. Verify emailed OTP
  app.post<{ Body: { signup_token?: string; email?: string; otp?: string } }>(
    "/api/v1/auth/public/signup/email/verify",
    { schema: { description: "Verify emailed signup code", tags } },
    async (req) => {
      limitIp(req);
      const prior = await optionalTicket(req.body?.signup_token);
      if (prior?.email) throw badRequest("AUTH_SIGNUP_STEP_DONE", "Email is already verified.");
      const email = normEmail(req.body?.email);
      if (!email) throw badRequest("AUTH_VERIFICATION_REQUIRED", "Email is required.");
      if (isHandleLike(email)) throw badRequest("AUTH_INVALID_EMAIL", "Enter your personal or work email (not a @zolexora.com handle).");
      await otp.consume(email, "signup", req.body?.otp);
      if (await repo.getAccountByEmail(email)) {
        throw conflict("AUTH_EMAIL_IN_USE", "This email already has an account. Sign in with it instead.");
      }
      return step({ ...(prior ?? { started_with: "email" as const }), email });
    },
  );

  // 4. Attach mobile number (PNV, Firebase SMS ID token, or raw phone if verification is disabled)
  app.post<{ Body: { signup_token?: string; pnv_token?: string; firebase_id_token?: string; phone_number?: string } }>(
    "/api/v1/auth/public/signup/phone",
    { schema: { description: "Attach verified mobile number during signup", tags } },
    async (req) => {
      limitIp(req);
      const body = req.body ?? {};
      const prior = await optionalTicket(body.signup_token);
      if (prior?.phone_number) throw badRequest("AUTH_SIGNUP_STEP_DONE", "Phone number is already added.");

      let phone: string | undefined;
      let verified = true;
      if (body.pnv_token) phone = await firebase.verifyPnvToken(body.pnv_token);
      else if (body.firebase_id_token) phone = (await firebase.verifyIdToken(body.firebase_id_token)).phoneNumber;
      else if (!opts.mobileVerificationRequired) {
        phone = normPhone(body.phone_number);
        verified = false;
        if (!E164.test(phone)) throw badRequest("AUTH_INVALID_PHONE", "Enter the phone number in international format, e.g. +919876543210.");
      } else {
        throw badRequest("AUTH_PHONE_VERIFICATION_REQUIRED", "Verify the mobile number with the SMS code.");
      }
      if (!phone || !E164.test(phone)) throw badRequest("AUTH_PHONE_NOT_VERIFIED", "The token carries no verified phone number.");

      const holder = await repo.getAccountByPhone(phone);
      if (holder && (holder.phone_verified || !verified)) {
        throw conflict("AUTH_PHONE_IN_USE", "This phone number already has an account. Sign in with it instead.");
      }
      return step({ ...(prior ?? { started_with: "phone" as const }), phone_number: phone, phone_verified: verified });
    },
  );

  // 5. Complete account creation: pick Personal ('user') or Business ('organisation'), custom zolexora_id, name/legal_name, password
  const signupCompleteHandler = async (
    req: FastifyRequest<{
      Body: {
        signup_token?: string;
        account_type?: "user" | "organisation";
        zolexora_id?: string;
        userid?: string;
        display_name?: string;
        legal_name?: string;
        trade_name?: string;
        password?: string;
        product?: string;
      };
    }>,
    reply: any,
  ) => {
    limitIp(req);
    const body = req.body ?? {};
    const facts = await tickets.read(body.signup_token);
    const pending = nextStep(facts);
    if (pending !== "account_setup") throw badRequest("AUTH_SIGNUP_INCOMPLETE", `Finish the "${pending}" step first.`);

    const accountType = body.account_type === "organisation" ? "organisation" : "user";
    const rawHandle = (body.zolexora_id ?? body.userid ?? "").trim();
    if (!rawHandle) {
      throw badRequest("AUTH_ZOLEXORA_ID_REQUIRED", "Choose a custom Zolexora ID (e.g. abc@zolexora.com).");
    }
    let handle: string;
    try {
      handle = formatZolexoraHandle(rawHandle);
    } catch (err: any) {
      throw badRequest("AUTH_INVALID_ID_FORMAT", err?.message || "Invalid Zolexora ID format.");
    }
    if (isReservedZolexoraHandle(handle)) {
      throw badRequest("AUTH_ZOLEXORA_ID_RESERVED", "That Zolexora ID is reserved. Choose another.");
    }
    if (await repo.isZolexoraIdTaken(handle)) {
      throw conflict("AUTH_ZOLEXORA_ID_TAKEN", `Zolexora ID "${handle}" is already taken.`);
    }

    const legalName = typeof body.legal_name === "string" ? body.legal_name.trim() : "";
    const tradeName = typeof body.trade_name === "string" ? body.trade_name.trim() : "";
    const displayName =
      accountType === "organisation"
        ? tradeName || legalName || (typeof body.display_name === "string" ? body.display_name.trim() : "")
        : typeof body.display_name === "string"
          ? body.display_name.trim()
          : legalName;

    if (accountType === "organisation" && (!legalName && !displayName)) {
      throw badRequest("AUTH_LEGAL_NAME_REQUIRED", "Enter your business legal name.");
    }
    if (!displayName || displayName.length < 2 || displayName.length > 160) {
      throw badRequest("AUTH_INVALID_NAME", "Enter a name between 2 and 160 characters.");
    }

    const passwordHash = await hashNewPassword(body.password);
    if (await pwned.isPwned(body.password as string)) {
      throw badRequest("AUTH_PASSWORD_PWNED", "This password has appeared in a data breach. Choose a stronger one.");
    }

    const account = await repo.createAccount({
      account_type: accountType,
      zolexora_id: handle,
      email: facts.email!,
      phone_number: facts.phone_number,
      phone_verified: facts.phone_verified === true,
      firebase_uid: facts.firebase_uid,
      display_name: displayName,
      legal_name: accountType === "organisation" ? legalName || displayName : null,
      trade_name: accountType === "organisation" ? tradeName || null : null,
      password_hash: passwordHash,
    });
    if (!account) {
      throw conflict("AUTH_USER_EXISTS", "An account with this email, phone, or Zolexora ID already exists.");
    }

    const res = await completeLogin(req, account, resolveProduct(req, body.product));
    return reply.status(201).send(res);
  };
  app.post("/api/v1/auth/public/signup/complete", { schema: { description: "Create user or organisation account with custom Zolexora ID", tags } }, signupCompleteHandler);
  app.post("/api/v1/auth/signup/complete", { schema: { description: "Create user or organisation account with custom Zolexora ID", tags } }, signupCompleteHandler);

  // 6. Unified Password Login (works for 'user', 'organisation', AND scoped 'member')
  const loginHandler = async (
    req: FastifyRequest<{
      Body: {
        identifier?: string;
        email?: string;
        phone_number?: string;
        zolexora_id?: string;
        password?: string;
        mfa_code?: string;
        product?: string;
        turnstile_token?: string;
      };
    }>,
  ) => {
    const body = req.body ?? {};
    const ip = getRemoteIp(req);
    await turnstile(req, "track1-public-login");

    const rawId = (body.identifier ?? body.email ?? body.phone_number ?? body.zolexora_id ?? "").trim();
    if (!rawId) throw invalidCredentials();
    const normId = rawId.includes("@") ? rawId.toLowerCase() : normPhone(rawId);
    const lockKeys = [`t1:ip:${ip}`, `t1:${ip}:${normId}`];
    await lockout.check(lockKeys);

    const password = body.password ?? "";
    assertPasswordSize(password);

    const account = await repo.getAccountByIdentifier(rawId);
    if (!account || !account.password_hash || account.password_hash.startsWith("!")) {
      await verifyPassword(password, await dummyHashPromise);
      await lockout.failure(lockKeys, ip);
      throw invalidCredentials();
    }
    const ok = await verifyPassword(password, account.password_hash);
    if (!ok) {
      await lockout.failure([...lockKeys, `account:${account.id}`], ip);
      throw invalidCredentials();
    }

    await lockout.success([...lockKeys, `account:${account.id}`], ip);
    return completeLogin(req, account, resolveProduct(req, body.product), body.mfa_code);
  };
  app.post("/api/v1/auth/public/login", { schema: { description: "Unified password login for user, organisation, and member accounts", tags } }, loginHandler);
  app.post("/api/v1/auth/login", { schema: { description: "Unified password login for user, organisation, and member accounts", tags } }, loginHandler);

  // 6b. MFA challenge completion after password login
  app.post<{ Body: { mfa_ticket?: string; code?: string } }>(
    "/api/v1/auth/mfa/verify",
    { schema: { description: "Complete login with a 6-digit TOTP authenticator code", tags } },
    async (req) => {
      const t = tokenService.verifyAndDecode(req.body?.mfa_ticket ?? "");
      const p = t.payload;
      if (!t.valid || p?.type !== "mfa_ticket" || !p.uid) {
        throw new AppError({ statusCode: 401, code: "AUTH_MFA_INVALID", message: "Sign-in challenge expired. Start again." });
      }
      const account = await repo.getAccountById(p.uid);
      if (!account || account.status !== "active") throw invalidCredentials();
      const keys = [`mfa:${account.id}`];
      await lockout.check(keys);
      const factor = await security.getFactor(account.id);
      if (!factor?.confirmed_at) throw invalidCredentials();
      const matchedStep = matchTotp(cipher.decrypt(factor.secret_encrypted), req.body?.code);
      if (matchedStep === null || !(await security.useStep(factor.id, matchedStep, false))) {
        await lockout.failure(keys, getRemoteIp(req));
        throw new AppError({ statusCode: 401, code: "AUTH_MFA_INVALID", message: "That authenticator code is not valid." });
      }
      await lockout.success(keys, getRemoteIp(req));
      const opened = await sessions.open(account.id, p.product ?? null, { ...clientInfo(req), mfa: true, supersede: "all" });
      return { success: true, next: "done" as const, ...opened, user: opened.account };
    },
  );

  // 7. Password reset request
  app.post<{ Body: { email?: string; turnstile_token?: string } }>(
    "/api/v1/auth/public/reset-password",
    { schema: { description: "Email a password reset code", tags } },
    async (req, reply) => {
      await turnstile(req, "track1-public-reset-password");
      limitIp(req);
      const email = normEmail(req.body?.email);
      if (email) {
        throttleOtp(email);
        const account = await repo.getAccountByEmail(email);
        if (account?.status === "active") {
          await mail.sendOtp(email, await otp.issue(email, "reset"), "reset", otp.ttlSeconds);
        }
      }
      return reply.status(200).send({ success: true, message: "If the account exists, a reset code has been sent." });
    },
  );

  // 8. Password reset confirm
  app.post<{ Body: { email?: string; otp?: string; new_password?: string } }>(
    "/api/v1/auth/public/reset-password/confirm",
    { schema: { description: "Confirm a password reset with emailed code", tags } },
    async (req, reply) => {
      limitIp(req);
      const email = normEmail(req.body?.email);
      const passwordHash = await hashNewPassword(req.body?.new_password);
      await otp.consume(email, "reset", req.body?.otp);

      const account = await repo.updateAccountPasswordByEmail(email, passwordHash);
      if (!account) throw invalidCredentials();
      await security.revokeAccountSessions(account.id, "password_reset");
      return reply.status(200).send({ success: true });
    },
  );
}
