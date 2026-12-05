import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { TestHarness } from "../helpers/http-client";
import { FIXTURES } from "../helpers/fixtures";
import { isValidZolexoraHandle, normalizeZolexoraHandle } from "../helpers/crypto";

describe("Tier 1: Feature 1 — Unified Track 1 Identity, Custom @zolexora.com IDs & Account Registration", () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await TestHarness.getInstance();
  });

  afterAll(async () => {
    await harness.teardown();
  });

  beforeEach(() => harness.resetState());

  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${harness.baseUrl}/api/v1/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };

  it("T1.1.01: Continue with Email (new) → emailed code → phone → custom @zolexora.com ID + password → ES256 session", async () => {
    const email = "new.consumer@example.com";
    const start = await post("/identify", { identifier: email, turnstile_token: FIXTURES.turnstile.valid });
    expect(start).toMatchObject({ status: 200, data: { exists: false, next: "verify_email" } });

    const code = harness.service.lastCode(email);
    expect(code).toMatch(/^\d{6}$/);
    const afterEmail = await post("/public/signup/email/verify", { email, otp: code });
    expect(afterEmail.data.next).toBe("verify_phone");

    const firebase_id_token = await harness.service.firebaseIdToken({ provider: "phone", phoneNumber: "+919811112222" });
    const afterPhone = await post("/public/signup/phone", { firebase_id_token, signup_token: afterEmail.data.signup_token });
    expect(afterPhone.data).toMatchObject({ next: "account_setup", phone_number: "+919811112222" });

    const done = await post("/signup/complete", {
      signup_token: afterPhone.data.signup_token,
      account_type: "user",
      zolexora_id: "public.consumer@zolexora.com",
      display_name: "Public Consumer",
      password: FIXTURES.passwords.standard,
    });
    expect(done.status).toBe(201);
    expect(done.data.user.account_type).toBe("user");
    expect(done.data.user.zolexora_id).toBe("public.consumer@zolexora.com");
    expect(isValidZolexoraHandle(done.data.user.zolexora_id)).toBe(true);
    expect(done.data.access_token).toBeDefined();

    const me = await fetch(`${harness.baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${done.data.access_token}` },
    });
    expect(me.status).toBe(200);
    expect((await me.json()).user.zolexora_id).toBe("public.consumer@zolexora.com");
  });

  it("T1.1.02: Continue with Google signs an existing account in without a password; Phone (existing) asks for it", async () => {
    const id_token = await harness.service.firebaseIdToken({ provider: "google.com", email: FIXTURES.emails.publicUser });
    const google = await post("/google", { id_token, turnstile_token: FIXTURES.turnstile.valid });
    expect(google.status).toBe(200);
    expect(google.data).toMatchObject({ next: "done", user: { email: FIXTURES.emails.publicUser } });
    expect(google.data.access_token).toBeDefined();

    const phone = await post("/identify", { identifier: "+919876543210", turnstile_token: FIXTURES.turnstile.valid });
    expect(phone.data).toMatchObject({ exists: true, next: "password" });
    const login = await post("/login", {
      identifier: "+919876543210",
      password: FIXTURES.passwords.standard,
      turnstile_token: FIXTURES.turnstile.valid,
    });
    expect(login.status).toBe(200);
    expect(login.data.access_token).toBeDefined();
  });

  it("T1.1.03: Consumer product login issues personal ES256 session", async () => {
    const login = await post("/login", {
      identifier: FIXTURES.emails.publicUser,
      password: FIXTURES.passwords.standard,
      product: "clarityfi",
      turnstile_token: FIXTURES.turnstile.valid,
    });

    expect(login.status).toBe(200);
    expect(login.data.success).toBe(true);
    expect(login.data.account.account_type).toBe("user");
    expect(login.data.access_token).toBeDefined();
    expect(login.data.refresh_token).toBeDefined();
  });

  it("T1.1.04: Unified business (organisation) login opens organisation product session", async () => {
    const login = await post("/login", {
      identifier: FIXTURES.emails.enterpriseUser,
      password: FIXTURES.passwords.standard,
      product: "fleetcores",
      turnstile_token: FIXTURES.turnstile.valid,
    });

    expect(login.status).toBe(200);
    expect(login.data.success).toBe(true);
    expect(login.data.account.account_type).toBe("organisation");
    expect(login.data.org.zolexora_org_id).toBe(FIXTURES.ids.validOrg);
    expect(login.data.access_token).toBeDefined();
  });

  it("T1.1.05: Account profile contains normalized @zolexora.com handle", async () => {
    const login = await post("/login", {
      identifier: FIXTURES.ids.validUser.toUpperCase(),
      password: FIXTURES.passwords.standard,
      turnstile_token: FIXTURES.turnstile.valid,
    });

    expect(login.status).toBe(200);
    expect(login.data.user.zolexora_id).toBeDefined();
    expect(isValidZolexoraHandle(login.data.user.zolexora_id)).toBe(true);
    expect(normalizeZolexoraHandle(login.data.user.zolexora_id)).toBe(login.data.user.zolexora_id);
  });
});
