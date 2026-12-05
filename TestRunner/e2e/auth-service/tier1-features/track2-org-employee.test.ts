import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { TestHarness } from "../helpers/http-client";
import { FIXTURES } from "../helpers/fixtures";
import { isValidZolexoraHandle, normalizeZolexoraHandle } from "../helpers/crypto";

describe("Tier 1: Feature 2 — Scoped Member Isolation, Track 2 Removal & OAuth2 PKCE", () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await TestHarness.getInstance();
  });

  afterAll(async () => {
    await harness.teardown();
  });

  beforeEach(() => harness.resetState());

  it("T1.2.01: Legacy Track 2 /api/v1/auth/employee/login endpoint is removed (404)", async () => {
    const res = await fetch(`${harness.baseUrl}/api/v1/auth/employee/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product: "fleetcores",
        org_id: FIXTURES.ids.validOrg,
        user_id_or_email: "dispatcher@zolexora.com",
        password: FIXTURES.passwords.standard,
        turnstile_token: FIXTURES.turnstile.valid,
      }),
    });

    expect(res.status).toBe(404);
  });

  it("T1.2.02: Scoped member logs in via unified /api/v1/auth/login with custom handle or uppercase org handle", async () => {
    const res = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product: "fleetcores",
        identifier: FIXTURES.ids.dispatcher.toUpperCase(),
        password: FIXTURES.passwords.standard,
        turnstile_token: FIXTURES.turnstile.valid,
      }),
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.account.account_type).toBe("member");
    expect(data.org.zolexora_org_id).toBe(FIXTURES.ids.validOrg);
    expect(isValidZolexoraHandle(data.org.zolexora_org_id)).toBe(true);
    expect(data.access_token).toBeDefined();
  });

  it("T1.2.03: Corporate staff provisioning strictly rejects public webmail domains", async () => {
    for (const webmail of FIXTURES.emails.webmailList) {
      const res = await harness.inviteEmployee(FIXTURES.ids.validOrg, webmail, FIXTURES.passwords.standard);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.code).toBe("AUTH_WEBMAIL_DOMAIN_FORBIDDEN");
    }
  });

  it("T1.2.04: Provisioned FleetCores member logs in directly via unified Track 1 and is blocked from other products", async () => {
    const created = await harness.inviteEmployee(
      FIXTURES.ids.validOrg,
      "fleet.driver01@acme-transport.com",
      FIXTURES.passwords.standard,
      { zolexora_id: "fleet.driver01@zolexora.com", product_scope: "fleetcores" },
    );
    expect(created.status).toBe(201);
    const { employee } = await created.json();
    expect(normalizeZolexoraHandle(employee.zolexora_id)).toBe("fleet.driver01@zolexora.com");

    // Succeeds for scoped product (fleetcores)
    const loginRes = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product: "fleetcores",
        identifier: employee.zolexora_id,
        password: FIXTURES.passwords.standard,
        turnstile_token: FIXTURES.turnstile.valid,
      }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = await loginRes.json();
    expect(loginData.account.account_type).toBe("member");
    expect(loginData.account.product_scope).toBe("fleetcores");
    expect(loginData.org.zolexora_org_id).toBe(FIXTURES.ids.validOrg);
    expect(loginData.access_token).toBeDefined();

    // Blocked for non-scoped product (marketplace)
    const crossProductRes = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product: "marketplace",
        identifier: employee.zolexora_id,
        password: FIXTURES.passwords.standard,
        turnstile_token: FIXTURES.turnstile.valid,
      }),
    });
    expect(crossProductRes.status).toBe(403);
    expect((await crossProductRes.json()).code).toBe("AUTH_PRODUCT_SCOPE_FORBIDDEN");
  });

  it("T1.2.05: OAuth2 PKCE authorize + token exchange mints ES256 product session for FleetCores", async () => {
    const verifier = "e2e-pkce-verifier-string-with-enough-entropy-123456";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const redirectUri = "http://localhost:3000/auth/callback";

    const ssoLoginRes = await fetch(`${harness.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product: "myaccount",
        identifier: FIXTURES.emails.enterpriseUser,
        password: FIXTURES.passwords.standard,
        turnstile_token: FIXTURES.turnstile.valid,
      }),
    });
    expect(ssoLoginRes.status).toBe(200);
    const { access_token: ssoToken } = await ssoLoginRes.json();

    const authRes = await fetch(`${harness.baseUrl}/api/v1/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ssoToken}` },
      body: JSON.stringify({
        product: "fleetcores",
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
      }),
    });
    expect(authRes.status).toBe(200);
    const { code } = await authRes.json();
    expect(code).toBeTruthy();

    const tokenRes = await fetch(`${harness.baseUrl}/api/v1/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = await tokenRes.json();
    expect(tokens.access_token).toBeDefined();
    expect(tokens.refresh_token).toBeDefined();
    expect(tokens.claims.product).toBe("fleetcores");
    expect(tokens.org.zolexora_org_id).toBe(FIXTURES.ids.validOrg);
  });
});
