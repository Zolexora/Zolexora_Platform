// Track 1: Continue with Google / Email / Phone / Zolexora ID, Personal & Business accounts, OAuth2 PKCE.
import { createHash } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { TURNSTILE, buildTestApp, firebaseIdToken, pnvToken, testFirebase, testTokens } from "./helpers/fakes.js";
import { InMemoryAuthRepository, TEST_PASSWORDS } from "./helpers/in-memory-auth.repository.js";

const PASSWORD = "SecureNewUserPass123!";
const TS = { turnstile_token: TURNSTILE.VALID_TOKEN };

let seq = 0;

describe("Track 1 — Unified Account Auth & OAuth2 PKCE", () => {
  let repo: InMemoryAuthRepository;
  let app: Awaited<ReturnType<typeof buildTestApp>>;

  const post = (url: string, payload: Record<string, unknown>, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: `/api/v1/auth/public${url}`, payload, headers });

  const verifyEmail = async (email: string, signup_token?: string) => {
    const res = await post("/signup/email/verify", { email, otp: app.mail.lastCode(email), signup_token });
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const verifyPhoneSms = async (phone: string, signup_token?: string) => {
    const firebase_id_token = await firebaseIdToken({ provider: "phone", phoneNumber: phone });
    return post("/signup/phone", { firebase_id_token, signup_token });
  };
  const complete = (
    signup_token: string,
    passwordOrOpts:
      | string
      | {
          password?: string;
          account_type?: "user" | "organisation";
          zolexora_id?: string;
          display_name?: string;
          legal_name?: string;
          trade_name?: string;
        } = PASSWORD,
  ) => {
    const opts = typeof passwordOrOpts === "string" ? { password: passwordOrOpts } : passwordOrOpts;
    seq += 1;
    const zolexora_id = opts.zolexora_id ?? `user_${seq}@zolexora.com`;
    return post("/signup/complete", {
      signup_token,
      account_type: opts.account_type ?? "user",
      zolexora_id,
      display_name: opts.display_name ?? "Asha Rao",
      legal_name: opts.legal_name,
      trade_name: opts.trade_name,
      password: opts.password ?? PASSWORD,
    });
  };

  beforeEach(async () => {
    repo = new InMemoryAuthRepository();
    app = await buildTestApp(repo);
  });
  afterEach(() => app.close());

  it("publishes the sign-in options", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/auth/public/config" });
    expect(res.json()).toEqual({
      mobile_verification_required: true,
      phone_number_verification: "pnv_or_sms",
      account_types: ["user", "organisation"],
    });
  });

  describe("Continue with Email", () => {
    it("existing email → password step, no code sent", async () => {
      const res = await post("/identify", { email: "Consumer@ClarityFi.app", ...TS });
      expect(res.json()).toMatchObject({ exists: true, next: "password", account_type: "user" });
      expect(app.mail.sent).toHaveLength(0);
      const login = await post("/login", { email: "consumer@clarityfi.app", password: TEST_PASSWORDS.standard, ...TS });
      expect(login.statusCode).toBe(200);
      expect(login.json().access_token).toBeTruthy();
      expect(login.json().refresh_token).toBeTruthy();
    });

    it("new email → verify email → verify phone → custom zolexora_id + name + password → signed in", async () => {
      const id = await post("/identify", { email: "asha@example.com", ...TS });
      expect(id.json()).toMatchObject({ exists: false, next: "verify_email" });

      const afterEmail = await verifyEmail("asha@example.com");
      expect(afterEmail.next).toBe("verify_phone");

      const afterPhone = await verifyPhoneSms("+919800000001", afterEmail.signup_token);
      expect(afterPhone.statusCode).toBe(200);
      expect(afterPhone.json()).toMatchObject({ next: "account_setup", email: "asha@example.com", phone_number: "+919800000001" });

      const avail = await app.inject({ method: "GET", url: "/api/v1/auth/handle-available?handle=asha.rao" });
      expect(avail.json()).toEqual({ available: true, zolexora_id: "asha.rao@zolexora.com" });

      const done = await complete(afterPhone.json().signup_token, { zolexora_id: "asha.rao@zolexora.com" });
      expect(done.statusCode).toBe(201);
      expect(done.json().user).toMatchObject({
        email: "asha@example.com",
        phone_number: "+919800000001",
        phone_verified: true,
        display_name: "Asha Rao",
        zolexora_id: "asha.rao@zolexora.com",
        account_type: "user",
      });

      const me = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { authorization: `Bearer ${done.json().access_token}` } });
      expect(me.statusCode).toBe(200);
      expect(me.json().user).toMatchObject({
        display_name: "Asha Rao",
        zolexora_id: "asha.rao@zolexora.com",
        account_type: "user",
        phone_number: "+919800000001",
        phone_verified: true,
        email_verified: true,
      });
      // Phone and custom Zolexora ID both sign in with the password.
      expect((await post("/login", { phone_number: "+91 98000 00001", password: PASSWORD, ...TS })).statusCode).toBe(200);
      expect((await post("/login", { zolexora_id: "asha.rao@zolexora.com", password: PASSWORD, ...TS })).statusCode).toBe(200);
      expect((await post("/identify", { phone_number: "+919800000001", ...TS })).json().next).toBe("password");
      expect((await post("/identify", { identifier: "asha.rao@zolexora.com", ...TS })).json()).toMatchObject({ exists: true, next: "password" });
    });

    it("Business (organisation) signup creates direct org session with custom zolexora_id", async () => {
      await post("/identify", { email: "ops@newfleet.io", ...TS });
      const { signup_token } = await verifyEmail("ops@newfleet.io");
      const afterPhone = await verifyPhoneSms("+919800000099", signup_token);
      expect(afterPhone.json().next).toBe("account_setup");

      const done = await complete(afterPhone.json().signup_token, {
        account_type: "organisation",
        zolexora_id: "newfleet@zolexora.com",
        legal_name: "NewFleet Logistics Pvt Ltd",
        trade_name: "NewFleet",
      });
      expect(done.statusCode).toBe(201);
      expect(done.json()).toMatchObject({
        next: "done",
        user: {
          account_type: "organisation",
          zolexora_id: "newfleet@zolexora.com",
          email: "ops@newfleet.io",
        },
        org: {
          zolexora_org_id: "newfleet@zolexora.com",
          legal_name: "NewFleet Logistics Pvt Ltd",
          name: "NewFleet",
        },
      });
      expect(done.json().access_token).toBeTruthy();

      const taken = await app.inject({ method: "GET", url: "/api/v1/auth/handle-available?handle=newfleet@zolexora.com" });
      expect(taken.json().available).toBe(false);
    });

    it("phone can be verified with Firebase PNV instead of the SMS code", async () => {
      await post("/identify", { email: "pnv@example.com", ...TS });
      const { signup_token } = await verifyEmail("pnv@example.com");
      const res = await post("/signup/phone", { signup_token, pnv_token: await pnvToken("+919800000002") });
      expect(res.json()).toMatchObject({ next: "account_setup", phone_number: "+919800000002" });
    });

    it("a wrong email code is rejected", async () => {
      await post("/identify", { email: "typo@example.com", ...TS });
      const res = await post("/signup/email/verify", { email: "typo@example.com", otp: "000000" === app.mail.lastCode("typo@example.com") ? "111111" : "000000" });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("Continue with Phone", () => {
    it("existing phone → password step", async () => {
      expect((await post("/identify", { phone_number: "+919876543210", ...TS })).json()).toMatchObject({ exists: true, next: "password" });
      expect((await post("/login", { phone_number: "+919876543210", password: TEST_PASSWORDS.standard, ...TS })).statusCode).toBe(200);
    });

    it("new phone → verify phone → verify email → name + password", async () => {
      expect((await post("/identify", { phone_number: "+919800000003", ...TS })).json()).toMatchObject({ exists: false, next: "verify_phone" });

      const afterPhone = (await verifyPhoneSms("+919800000003")).json();
      expect(afterPhone.next).toBe("verify_email");

      const send = await post("/signup/email/send", { signup_token: afterPhone.signup_token, email: "ravi@example.com" });
      expect(send.statusCode).toBe(200);
      const afterEmail = await verifyEmail("ravi@example.com", afterPhone.signup_token);
      expect(afterEmail).toMatchObject({ next: "account_setup", phone_number: "+919800000003", email: "ravi@example.com" });

      expect((await complete(afterEmail.signup_token)).statusCode).toBe(201);
    });

    it("rejects numbers that are not in international format", async () => {
      expect((await post("/identify", { phone_number: "9876543210", ...TS })).statusCode).toBe(400);
    });

    it("an email that already has an account cannot be attached", async () => {
      const { signup_token } = (await verifyPhoneSms("+919800000004")).json();
      const res = await post("/signup/email/send", { signup_token, email: "consumer@clarityfi.app" });
      expect(res.statusCode).toBe(409);
    });
  });

  describe("Continue with Google", () => {
    it("existing account (same verified email) → signed in without a password, and linked", async () => {
      const id_token = await firebaseIdToken({ uid: "g_consumer", email: "consumer@clarityfi.app" });
      const res = await post("/google", { id_token, ...TS });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ next: "done", user: { email: "consumer@clarityfi.app" } });
      expect(res.json().access_token).toBeTruthy();
      expect((await repo.getAccountByEmail("consumer@clarityfi.app"))!.firebase_uid).toBe("g_consumer");
    });

    it("new Google user → verify phone → account_setup → signed in", async () => {
      const id_token = await firebaseIdToken({ uid: "g_new", email: "new.google@gmail.com", name: "Neha" });
      const start = (await post("/google", { id_token, ...TS })).json();
      expect(start).toMatchObject({ next: "verify_phone", email: "new.google@gmail.com", suggested_name: "Neha" });

      const afterPhone = (await verifyPhoneSms("+919800000005", start.signup_token)).json();
      expect(afterPhone.next).toBe("account_setup");
      expect((await complete(afterPhone.signup_token)).statusCode).toBe(201);

      // Next time: straight in, matched by the Firebase UID.
      const again = await post("/google", { id_token: await firebaseIdToken({ uid: "g_new", email: "new.google@gmail.com" }), ...TS });
      expect(again.json().next).toBe("done");
    });

    it("requires a Google sign-in with a verified email", async () => {
      for (const id_token of [
        await firebaseIdToken({ provider: "phone", phoneNumber: "+919800000006" }),
        await firebaseIdToken({ email: "unverified@gmail.com", emailVerified: false }),
      ]) {
        expect((await post("/google", { id_token, ...TS })).statusCode).toBe(400);
      }
    });
  });

  describe("MOBILE_OTP_VERIFICATION", () => {
    it("true: the account cannot be created before the phone is verified", async () => {
      await post("/identify", { email: "skip@example.com", ...TS });
      const { signup_token } = await verifyEmail("skip@example.com");
      const res = await complete(signup_token);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("AUTH_SIGNUP_INCOMPLETE");
    });

    it("true: a typed-in number without PNV/SMS is refused", async () => {
      const res = await post("/signup/phone", { phone_number: "+919800000010" });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("AUTH_PHONE_VERIFICATION_REQUIRED");
    });

    describe("false: the mobile number is still asked for, but not verified", () => {
      beforeEach(async () => {
        await app.close();
        app = await buildTestApp(repo, undefined, { mobileVerificationRequired: false });
      });

      it("email sign-up → number typed in → account_setup; stored unverified", async () => {
        await post("/identify", { email: "nophone@example.com", ...TS });
        const afterEmail = await verifyEmail("nophone@example.com");
        expect(afterEmail.next).toBe("verify_phone"); // the number is always asked for
        expect((await complete(afterEmail.signup_token)).json().code).toBe("AUTH_SIGNUP_INCOMPLETE");

        const afterPhone = await post("/signup/phone", { phone_number: "+91 98000 00011", signup_token: afterEmail.signup_token });
        expect(afterPhone.json()).toMatchObject({ next: "account_setup", phone_number: "+919800000011" });
        const done = await complete(afterPhone.json().signup_token);
        expect(done.statusCode).toBe(201);
        expect(done.json().user).toMatchObject({ phone_number: "+919800000011", phone_verified: false });
      });

      it("phone-first sign-up works without the SMS code", async () => {
        const afterPhone = (await post("/signup/phone", { phone_number: "+919800000012" })).json();
        expect(afterPhone.next).toBe("verify_email");
        await post("/signup/email/send", { signup_token: afterPhone.signup_token, email: "phonefirst@example.com" });
        const afterEmail = await verifyEmail("phonefirst@example.com", afterPhone.signup_token);
        expect((await complete(afterEmail.signup_token)).statusCode).toBe(201);
        expect((await post("/login", { phone_number: "+919800000012", password: PASSWORD, ...TS })).statusCode).toBe(200);
      });

      it("a typed-in number cannot take one that is already used; a verified one takes it over", async () => {
        const typed = (await post("/signup/phone", { phone_number: "+919800000013" })).json();
        await post("/signup/email/send", { signup_token: typed.signup_token, email: "squatter@example.com" });
        expect((await complete((await verifyEmail("squatter@example.com", typed.signup_token)).signup_token)).statusCode).toBe(201);

        expect((await post("/signup/phone", { phone_number: "+919800000013" })).statusCode).toBe(409);

        // The real owner proves the number by SMS: it moves to their new account.
        const owner = await verifyPhoneSms("+919800000013");
        expect(owner.statusCode).toBe(200);
        await post("/signup/email/send", { signup_token: owner.json().signup_token, email: "owner@example.com" });
        const done = await complete((await verifyEmail("owner@example.com", owner.json().signup_token)).signup_token);
        expect(done.json().user).toMatchObject({ phone_number: "+919800000013", phone_verified: true });
        expect((await repo.getAccountByEmail("squatter@example.com"))!.phone_number).toBeNull();
      });
    });
  });

  describe("OAuth2 PKCE Central SSO", () => {
    it("issues a single-use S256 PKCE code for allowed redirect_uri and exchanges it for ES256 tokens", async () => {
      const allowedOrigin = process.env.OAUTH_ALLOWED_REDIRECT_ORIGINS?.split(",")[0]?.trim();
      if (!allowedOrigin) throw new Error("OAUTH_ALLOWED_REDIRECT_ORIGINS is required from Infisical.");
      const redirectUri = `${allowedOrigin}/auth/callback`;
      const login = (await post("/login", { email: "consumer@clarityfi.app", password: TEST_PASSWORDS.standard, ...TS })).json();
      const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk-extra";
      const challenge = createHash("sha256").update(verifier).digest("base64url");

      const authRes = await app.inject({
        method: "POST",
        url: "/api/v1/oauth/authorize",
        headers: { authorization: `Bearer ${login.access_token}` },
        payload: {
          product: "fleetcores",
          redirect_uri: redirectUri,
          code_challenge: challenge,
          code_challenge_method: "S256",
        },
      });
      expect(authRes.statusCode).toBe(200);
      const { code } = authRes.json();
      expect(code).toBeTruthy();

      // Wrong verifier fails
      const badVerifier = await app.inject({
        method: "POST",
        url: "/api/v1/oauth/token",
        payload: {
          grant_type: "authorization_code",
          code,
          code_verifier: "wrong-verifier-value-that-is-at-least-43-chars-long",
          redirect_uri: redirectUri,
        },
      });
      expect(badVerifier.statusCode).toBe(401);

      // Reusing consumed code also fails
      const replay = await app.inject({
        method: "POST",
        url: "/api/v1/oauth/token",
        payload: {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
      });
      expect(replay.statusCode).toBe(401);

      // Fresh code + valid verifier succeeds
      const authRes2 = await app.inject({
        method: "POST",
        url: "/api/v1/oauth/authorize",
        headers: { authorization: `Bearer ${login.access_token}` },
        payload: {
          product: "fleetcores",
          redirect_uri: redirectUri,
          code_challenge: challenge,
        },
      });
      const tok = await app.inject({
        method: "POST",
        url: "/api/v1/oauth/token",
        payload: {
          grant_type: "authorization_code",
          code: authRes2.json().code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
      });
      expect(tok.statusCode).toBe(200);
      expect(tok.json().access_token).toBeTruthy();
      expect(tok.json().refresh_token).toBeTruthy();
      expect(tok.json().claims.product).toBe("fleetcores");
    });

    it("rejects disallowed OAuth redirect origins", async () => {
      const login = (await post("/login", { email: "consumer@clarityfi.app", password: TEST_PASSWORDS.standard, ...TS })).json();
      const challenge = createHash("sha256").update("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk-extra").digest("base64url");
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/oauth/authorize",
        headers: { authorization: `Bearer ${login.access_token}` },
        payload: {
          product: "fleetcores",
          redirect_uri: "https://evil-phish.example.com/callback",
          code_challenge: challenge,
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("OAUTH_REDIRECT_FORBIDDEN");
    });
  });

  describe("Security", () => {
    it("rejects Firebase tokens with a bad signature, issuer, audience or age", async () => {
      const good = await firebaseIdToken({ email: "x@gmail.com" });
      const forged = good.slice(0, -4) + (good.endsWith("AAAA") ? "BBBB" : "AAAA");
      for (const id_token of [
        forged,
        await firebaseIdToken({ email: "x@gmail.com", issuer: "https://evil.test" }),
        await firebaseIdToken({ email: "x@gmail.com", audience: "other-project" }),
        await firebaseIdToken({ email: "x@gmail.com", issuedAt: Math.floor(Date.now() / 1000) - 600 }),
        testTokens().signJwt({ uid: "x", email: "x@gmail.com" }), // a Zolexora session token is not a Firebase token
        "not-a-jwt",
      ]) {
        const res = await post("/google", { id_token, ...TS });
        expect(res.statusCode).toBe(401);
        expect(res.json().code).toBe("AUTH_FIREBASE_TOKEN_INVALID");
      }
    });

    it("a phone number that already has an account cannot be reused", async () => {
      const res = await verifyPhoneSms("+919876543210");
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("AUTH_PHONE_IN_USE");
    });

    it("sign-up tokens and session tokens are not interchangeable", async () => {
      const { signup_token } = (await verifyPhoneSms("+919800000007")).json();
      const me = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { authorization: `Bearer ${signup_token}` } });
      expect(me.statusCode).toBe(401);
      const session = testTokens().signJwt({ uid: "u1", email: "u1@example.com" });
      expect((await complete(session)).statusCode).toBe(401);
      expect((await complete(signup_token.slice(0, -2) + "xx")).statusCode).toBe(401);
    });

    it("PNV tokens are refused when PNV is not configured", async () => {
      await app.close();
      app = await buildTestApp(repo, undefined, { firebase: testFirebase(false) });
      const res = await post("/signup/phone", { pnv_token: await pnvToken("+919800000008") });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("AUTH_PNV_UNAVAILABLE");
    });

    it("password policy: 12 to 1024 bytes", async () => {
      const ticket = async (n: number) => {
        await post("/identify", { email: `len${n}@example.com`, ...TS });
        const { signup_token } = await verifyEmail(`len${n}@example.com`);
        return (await verifyPhoneSms(`+9198000001${String(n).padStart(2, "0").slice(-2)}`, signup_token)).json().signup_token;
      };
      expect((await complete(await ticket(11), "A".repeat(11))).json().code).toBe("AUTH_PASSWORD_POLICY_VIOLATION");
      expect((await complete(await ticket(12), "A".repeat(12))).statusCode).toBe(201);
      expect((await complete(await ticket(24), "A".repeat(1024))).statusCode).toBe(201);
      expect((await complete(await ticket(25), "A".repeat(1025))).json().code).toBe("AUTH_PASSWORD_POLICY_VIOLATION");
    });

    it("Continue with Email / Google / Login require Turnstile", async () => {
      for (const [url, body] of [["/identify", { email: "a@example.com" }], ["/google", { id_token: "x" }], ["/login", { email: "a@example.com", password: "x" }]] as const) {
        expect((await post(url, body)).json().code).toBe("AUTH_TURNSTILE_REQUIRED");
      }
    });
  });
});
