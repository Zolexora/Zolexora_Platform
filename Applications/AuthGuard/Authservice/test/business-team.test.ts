// ADR 0004 §2-3a, ADR 0005 & v2 Unified Accounts: org compliance PAN, scoped members, RBAC, catalog, MFA.
import { createHash, createPublicKey, verify } from "node:crypto";
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { TURNSTILE, buildTestApp, firebaseIdToken } from "./helpers/fakes.js";
import { InMemoryAuthRepository, SEED, TEST_PASSWORDS } from "./helpers/in-memory-auth.repository.js";
import { ACCOUNTS, adminAuth, bearerFor, loginAs } from "./helpers/business.js";
import { TEST_PRODUCT_KEYS } from "./helpers/test-env.js";
import { hashPassword } from "@zolexora/utils";
import { currentStep, totpCode } from "../src/services/totp.service.js";

const ORG = ACCOUNTS.defaultOrg.zx;
const COMPANY_PAN = "AABCZ1234F";
const NEW_PASSWORD = "Brand-New-Staff-Pass-2026";
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("Businesses, scoped members and RBAC (v2)", () => {
  let repo: InMemoryAuthRepository;
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let orgSeq = 0;
  let passwordHash: string;

  const inject = (method: string, url: string, headers: Record<string, string> = {}, payload?: unknown) =>
    app.inject({ method: method as any, url, headers, payload: payload as any });

  const createOrgAccount = async (handle?: string, legalName = "Meena Textiles Private Limited") => {
    orgSeq += 1;
    const h = handle ?? `meena${orgSeq}`;
    const acc = await repo.createAccount({
      account_type: "organisation",
      zolexora_id: `${h}@zolexora.com`,
      email: `ops+${h}@example.com`,
      display_name: legalName,
      legal_name: legalName,
      password_hash: passwordHash,
    });
    const hdrs = await bearerFor(app, acc!.zolexora_id);
    return { orgId: acc!.zolexora_id, account: acc!, headers: hdrs };
  };

  const roleId = async (org: string, key: string, scope = "org") =>
    (await inject("GET", `/api/v1/organizations/${org}/roles`, adminAuth())).json().roles.find((r: any) => r.key === key && r.scope === scope).id;

  const enrol = async (headers: Record<string, string>) => {
    const { secret } = (await inject("POST", "/api/v1/auth/mfa/setup", headers)).json();
    const step = currentStep();
    expect((await inject("POST", "/api/v1/auth/mfa/confirm", headers, { code: totpCode(secret, step) })).statusCode).toBe(200);
    return { secret, step };
  };

  beforeAll(async () => {
    passwordHash = await hashPassword(TEST_PASSWORDS.standard);
  });

  beforeEach(async () => {
    repo = new InMemoryAuthRepository();
    app = await buildTestApp(repo);
  });
  afterEach(() => app.close());

  // ── Optional PAN & Profile on myaccount ───────────────────────────────────
  describe("org compliance PAN & unified profile", () => {
    it("derives business_kind from optional PAN, never leaks PAN, and blocks duplicates across orgs", async () => {
      const first = await createOrgAccount();
      const res = await inject("PUT", `/api/v1/organizations/${first.orgId}/compliance-pan`, first.headers, { pan: COMPANY_PAN });
      expect(res.statusCode).toBe(200);
      expect(res.json().organization).toMatchObject({ business_kind: "company", pan_last4: "234F" });
      expect(JSON.stringify(res.json())).not.toContain(COMPANY_PAN);

      // Locked once linked
      const lock = await inject("PUT", `/api/v1/organizations/${first.orgId}/compliance-pan`, first.headers, { pan: "AABCY1234F" });
      expect(lock.json().code).toBe("ORG_PAN_LOCKED");

      const second = await createOrgAccount();
      const dup = await inject("PUT", `/api/v1/organizations/${second.orgId}/compliance-pan`, second.headers, { pan: COMPANY_PAN });
      expect(dup.statusCode).toBe(409);
      expect(dup.json().code).toBe("ORG_PAN_EXISTS");

      // Personal PAN allows follow-up flag and can be reused across orgs
      const third = await createOrgAccount();
      expect((await inject("PUT", `/api/v1/organizations/${third.orgId}/compliance-pan`, third.headers, { pan: "ABCPE1234F" })).json().code).toBe("ORG_FOLLOW_UP_REQUIRED");
      const linkedP = await inject("PUT", `/api/v1/organizations/${third.orgId}/compliance-pan`, third.headers, { pan: "ABCPE1234F", has_business_registration: true });
      expect(linkedP.json().organization.business_kind).toBe("proprietor");

      const fourth = await createOrgAccount();
      const llp = await inject("PUT", `/api/v1/organizations/${fourth.orgId}/compliance-pan`, fourth.headers, { pan: "ABCFE1234F", has_llpin: true });
      expect(llp.json().organization.business_kind).toBe("llp");
    });

    it("PATCH /api/v1/me/profile edits org name/activity, validates activity keys, and close revokes sessions", async () => {
      const c = await createOrgAccount();
      const bad = await inject("PATCH", "/api/v1/me/profile", c.headers, { activity_primary: "space_mining" });
      expect(bad.json().code).toBe("ORG_UNKNOWN_ACTIVITY");

      const edit = await inject("PATCH", "/api/v1/me/profile", c.headers, { trade_name: "Meena Silks", activity_primary: "textiles_apparel" });
      expect(edit.statusCode).toBe(200);
      expect(edit.json().organization.name).toBe("Meena Silks");
      expect(edit.json().changed).toContain("trade_name");

      const wrong = await inject("POST", `/api/v1/organizations/${c.orgId}/close`, c.headers, { confirm: "yes" });
      expect(wrong.json().code).toBe("ORG_CLOSE_CONFIRM");
      expect((await inject("POST", `/api/v1/organizations/${c.orgId}/close`, c.headers, { confirm: c.orgId })).statusCode).toBe(200);
      expect((await inject("GET", "/api/v1/auth/me", c.headers)).statusCode).toBe(401);
    });
  });

  // ── Unified sessions, JWKS, refresh rotation, single active session ───────
  describe("unified account sessions", () => {
    it("issues an ES256 token verified by JWKS, and /auth/me recomputes member RBAC live", async () => {
      const s = (await loginAs(app, ACCOUNTS.dispatcher.zx, TEST_PASSWORDS.standard, "fleetcores")).json();
      expect(s.access_token).toBeTruthy();
      expect(s.expires_in).toBe(900);
      expect(s.claims.product).toBe("fleetcores");
      expect(s.claims.account_type).toBe("member");

      const jwks = (await inject("GET", "/.well-known/jwks.json")).json();
      const [h, p, sig] = s.access_token.split(".");
      const head = JSON.parse(Buffer.from(h, "base64url").toString());
      expect(head.alg).toBe("ES256");
      const key = createPublicKey({ key: jwks.keys.find((k: any) => k.kid === head.kid), format: "jwk" });
      expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);

      // Promote dispatcher to admin -> /auth/me reflects it immediately without re-login
      await inject("PATCH", `/api/v1/organizations/${ORG}/members/${ACCOUNTS.dispatcher.id}`, adminAuth(), {
        org_role_id: await roleId(ORG, "admin"),
      });
      const me = (await inject("GET", "/api/v1/auth/me", bearer(s.access_token))).json();
      expect(me.role).toBe("admin");
      expect(me.permissions).toContain("org:team:manage");
    });

    it("rotates refresh tokens and revokes the session if an old refresh token is reused", async () => {
      const first = (await loginAs(app, ACCOUNTS.consumer.zx)).json();
      const second = await inject("POST", "/api/v1/auth/token/refresh", {}, { refresh_token: first.refresh_token });
      expect(second.statusCode).toBe(200);
      expect(second.json().refresh_token).not.toBe(first.refresh_token);

      const replay = await inject("POST", "/api/v1/auth/token/refresh", {}, { refresh_token: first.refresh_token });
      expect(replay.json().code).toBe("AUTH_REFRESH_REUSED");
      expect((await inject("POST", "/api/v1/auth/token/refresh", {}, { refresh_token: second.json().refresh_token })).statusCode).toBe(401);
      expect((await inject("GET", "/api/v1/auth/me", bearer(second.json().access_token))).statusCode).toBe(401);
    });

    it("enforces single active session on direct login (user/org/member & Track 2 admin)", async () => {
      const a = (await loginAs(app, ACCOUNTS.consumer.zx)).json();
      const b = (await loginAs(app, ACCOUNTS.consumer.zx)).json();
      expect((await inject("GET", "/api/v1/auth/me", bearer(a.access_token))).statusCode).toBe(401);
      expect((await inject("GET", "/api/v1/auth/me", bearer(b.access_token))).statusCode).toBe(200);
      expect((await inject("GET", "/api/v1/auth/sessions", bearer(b.access_token))).json().sessions).toHaveLength(1);
      expect((await inject("POST", "/api/v1/auth/sessions/revoke-others", bearer(b.access_token))).json().revoked).toBe(0);

      const emp1 = (await loginAs(app, ACCOUNTS.dispatcher.zx)).json();
      const emp2 = (await loginAs(app, ACCOUNTS.dispatcher.zx)).json();
      expect((await inject("GET", "/api/v1/auth/me", bearer(emp1.access_token))).statusCode).toBe(401);
      expect((await inject("GET", "/api/v1/auth/me", bearer(emp2.access_token))).statusCode).toBe(200);

      const adm1 = (await inject("POST", "/api/v1/auth/admin/login", {}, { email: "superadmin@zolexora.com", password: TEST_PASSWORDS.admin, turnstile_token: TURNSTILE.VALID_TOKEN })).json();
      const adm2 = (await inject("POST", "/api/v1/auth/admin/login", {}, { email: "superadmin@zolexora.com", password: TEST_PASSWORDS.admin, turnstile_token: TURNSTILE.VALID_TOKEN })).json();
      expect((await inject("GET", "/api/v1/auth/me", bearer(adm1.customToken))).statusCode).toBe(401);
      expect((await inject("GET", "/api/v1/auth/me", bearer(adm2.customToken))).statusCode).toBe(200);
    });
  });

  // ── Scoped members & Denebpollux Driver isolation ─────────────────────────
  describe("scoped member creation, reset-password & strict isolation", () => {
    it("organisation creates a scoped FleetCores driver; driver logs into FleetCores only and is blocked from other products/org profile", async () => {
      const deneb = await createOrgAccount("denebpollux", "Denebpollux Logistics");
      await inject("PUT", "/api/v1/catalog/fleetcores", { "x-product-key": TEST_PRODUCT_KEYS.fleetcores }, {
        permissions: [
          { key: "fleetcores:trips:view", description: "View trips" },
          { key: "fleetcores:trips:complete", description: "Complete delivery" },
        ],
      });
      const driverRole = (await inject("POST", `/api/v1/organizations/${deneb.orgId}/roles`, deneb.headers, {
        scope: "fleetcores",
        name: "Driver",
        permissions: ["fleetcores:trips:view", "fleetcores:trips:complete"],
      })).json().role;

      const driverRes = await inject("POST", `/api/v1/organizations/${deneb.orgId}/members`, deneb.headers, {
        product_scope: "fleetcores",
        zolexora_id: "driver.raju@zolexora.com",
        legal_name: "Raju Sharma",
        email: "raju.driver@gmail.com", // allowed because role is Driver
        phone_number: "+919876500111",
        alt_phone: "+919876500222",
        password: NEW_PASSWORD,
        org_role_id: await roleId(deneb.orgId, "member"),
        product_roles: { fleetcores: driverRole.id },
        overrides: [{ permission: "org:team:view", effect: "grant" }],
      });
      expect(driverRes.statusCode).toBe(201);
      expect(driverRes.json().employee).toMatchObject({
        zolexora_id: "driver.raju@zolexora.com",
        product_scope: "fleetcores",
        org_id: deneb.orgId,
        alt_phone: "+919876500222",
      });

      // Corporate staff without partner role still forbids webmail
      const blockedStaff = await inject("POST", `/api/v1/organizations/${deneb.orgId}/members`, deneb.headers, {
        email: "bad.staff@gmail.com",
        password: NEW_PASSWORD,
        product_scope: "fleetcores",
        org_role_id: await roleId(deneb.orgId, "member"),
      });
      expect(blockedStaff.json().code).toBe("AUTH_WEBMAIL_DOMAIN_FORBIDDEN");

      // Driver signs into FleetCores via unified Track 1 login -> allowed + has role permissions
      const fleetcoresLogin = await loginAs(app, "driver.raju@zolexora.com", NEW_PASSWORD, "fleetcores");
      expect(fleetcoresLogin.statusCode).toBe(200);
      expect(fleetcoresLogin.json().claims).toMatchObject({
        account_type: "member",
        product: "fleetcores",
        product_scope: "fleetcores",
        org_id: deneb.orgId,
      });
      expect(fleetcoresLogin.json().claims.permissions).toContain("fleetcores:trips:complete");
      expect(fleetcoresLogin.json().claims.permissions).toContain("org:team:view");

      // Driver tries signing into Marketplace -> 403 AUTH_PRODUCT_SCOPE_FORBIDDEN
      const mktLogin = await loginAs(app, "driver.raju@zolexora.com", NEW_PASSWORD, "marketplace");
      expect(mktLogin.statusCode).toBe(403);
      expect(mktLogin.json().code).toBe("AUTH_PRODUCT_SCOPE_FORBIDDEN");

      // Driver tries OAuth PKCE authorize for Marketplace -> 403 AUTH_PRODUCT_SCOPE_FORBIDDEN
      const allowedOrigin = process.env.OAUTH_ALLOWED_REDIRECT_ORIGINS?.split(",")[0]?.trim();
      if (!allowedOrigin) throw new Error("OAUTH_ALLOWED_REDIRECT_ORIGINS is required from Infisical.");
      const challenge = createHash("sha256").update("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk-extra").digest("base64url");
      const mktOauth = await inject("POST", "/api/v1/oauth/authorize", bearer(fleetcoresLogin.json().access_token), {
        product: "marketplace",
        redirect_uri: `${allowedOrigin}/callback`,
        code_challenge: challenge,
      });
      expect(mktOauth.statusCode).toBe(403);
      expect(mktOauth.json().code).toBe("AUTH_PRODUCT_SCOPE_FORBIDDEN");

      // Driver cannot edit organisation profile on myaccount or use Google sign-in
      expect((await inject("PATCH", "/api/v1/me/profile", bearer(fleetcoresLogin.json().access_token), { display_name: "Hijacked" })).statusCode).toBe(403);
      const googleTry = await inject("POST", "/api/v1/auth/google", {}, {
        id_token: await firebaseIdToken({ uid: "g_driver", email: "raju.driver@gmail.com" }),
        turnstile_token: TURNSTILE.VALID_TOKEN,
      });
      expect(googleTry.statusCode).toBe(403);
      expect(googleTry.json().code).toBe("AUTH_MEMBER_PASSWORD_REQUIRED");

      // Direct reset password revokes existing session & applies new password immediately
      const reset = await inject("POST", `/api/v1/organizations/${deneb.orgId}/members/${driverRes.json().member_id}/reset-password`, deneb.headers, {
        password: "RotatedDriverPass999!",
      });
      expect(reset.statusCode).toBe(200);
      expect((await inject("GET", "/api/v1/auth/me", bearer(fleetcoresLogin.json().access_token))).statusCode).toBe(401);
      expect((await loginAs(app, "driver.raju@zolexora.com", NEW_PASSWORD, "fleetcores")).statusCode).toBe(401);
      expect((await loginAs(app, "driver.raju@zolexora.com", "RotatedDriverPass999!", "fleetcores")).statusCode).toBe(200);
    });

    it("admin locks out after 5 wrong passwords (persisted in DB) and bulk-create works", async () => {
      const orgAcc = await createOrgAccount();
      const clientRole = (await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/roles`, orgAcc.headers, { scope: "org", name: "Client", permissions: ["org:profile:view"] })).json().role;
      const bulkRes = await inject("POST", "/api/v1/auth/employee/bulk-create", orgAcc.headers, {
        org_id: orgAcc.orgId,
        employees: [
          { legal_name: "Acme Client", email: "acme.client@gmail.com", phone_number: "+919876500333", password: NEW_PASSWORD, org_role_id: clientRole.id },
          { legal_name: "Blocked Webmail Staff", email: "bad.corp@gmail.com", password: NEW_PASSWORD, org_role_id: await roleId(orgAcc.orgId, "member") },
        ],
      });
      expect(bulkRes.statusCode).toBe(201);
      expect(bulkRes.json().created_count).toBe(1);
      expect(bulkRes.json().failed_count).toBe(1);
      expect(bulkRes.json().errors[0]).toMatchObject({ row: 2, code: "AUTH_WEBMAIL_DOMAIN_FORBIDDEN" });

      for (let i = 0; i < 5; i++) await loginAs(app, ACCOUNTS.dispatcher.zx, "Wrong-Password-123");
      expect((await loginAs(app, ACCOUNTS.dispatcher.zx, TEST_PASSWORDS.standard)).statusCode).toBe(429);
      const other = await buildTestApp(repo);
      expect((await loginAs(other, ACCOUNTS.dispatcher.zx, TEST_PASSWORDS.standard)).statusCode).toBe(429);
      await other.close();
    });
  });

  // ── Guard rails ───────────────────────────────────────────────────────────
  describe("guard rails", () => {
    let orgAcc: Awaited<ReturnType<typeof createOrgAccount>>;
    let adminMemberId: string;
    let asAdmin: Record<string, string>;

    beforeEach(async () => {
      orgAcc = await createOrgAccount();
      const m = await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/members`, orgAcc.headers, {
        email: `admin@${orgAcc.orgId.split("@")[0]}.test`,
        password: NEW_PASSWORD,
        org_role_id: await roleId(orgAcc.orgId, "admin"),
        product_scope: "org",
      });
      expect(m.statusCode).toBe(201);
      adminMemberId = m.json().member_id;
      const l = await loginAs(app, m.json().employee.zolexora_id, NEW_PASSWORD, "org");
      asAdmin = bearer(l.json().access_token);
    });

    it("admins can't touch primary owner account, nobody suspends themselves, owner role is immutable", async () => {
      expect((await inject("PATCH", `/api/v1/organizations/${orgAcc.orgId}/members/${orgAcc.account.id}`, asAdmin, { status: "suspended" })).statusCode).toBe(404);
      expect((await inject("PATCH", `/api/v1/organizations/${orgAcc.orgId}/members/${adminMemberId}`, asAdmin, { status: "suspended" })).statusCode).toBe(403);
      expect((await inject("PATCH", `/api/v1/organizations/${orgAcc.orgId}/roles/${await roleId(orgAcc.orgId, "owner")}`, orgAcc.headers, { blocks: [] })).statusCode).toBe(403);
    });

    it("blocks beat grants, owner-only permissions can't be granted, and holding rule holds", async () => {
      expect((await inject("PUT", `/api/v1/organizations/${orgAcc.orgId}/members/${adminMemberId}/overrides`, orgAcc.headers, { permission: "org:team:invite", effect: "block" })).statusCode).toBe(200);
      const access = (await inject("GET", `/api/v1/organizations/${orgAcc.orgId}/members/${adminMemberId}/access`, orgAcc.headers)).json();
      expect(access.permissions).not.toContain("org:team:invite");
      expect(access.explain["org:team:invite"]).toContain("blocked for this person");

      expect((await inject("PUT", `/api/v1/organizations/${orgAcc.orgId}/members/${adminMemberId}/overrides`, orgAcc.headers, { permission: "org:business:close", effect: "grant" })).statusCode).toBe(400);
      expect((await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/roles`, orgAcc.headers, { scope: "org", name: "Closer", permissions: ["org:ownership:transfer"] })).statusCode).toBe(400);

      // Admin does not hold payouts/billing
      const r = await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/roles`, asAdmin, { scope: "org", name: "Payout Clerk", permissions: ["common:billing:manage"] });
      expect(r.statusCode).toBe(403);
    });

    it("payouts go to a custom role only when MFA is required, and disabling a built-in role moves people", async () => {
      const body = { scope: "org", name: "Accounts Admin", permissions: ["org:profile:view", "org:payouts:manage"] };
      expect((await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/roles`, orgAcc.headers, body)).statusCode).toBe(400);
      expect((await inject("PUT", `/api/v1/organizations/${orgAcc.orgId}/security`, orgAcc.headers, { mfa_policy: "required" })).statusCode).toBe(200);
      expect((await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/roles`, orgAcc.headers, body)).statusCode).toBe(403);

      const { secret, step } = await enrol(orgAcc.headers);
      const mfaLogin = (await inject("POST", "/api/v1/auth/login", {}, {
        identifier: orgAcc.orgId,
        password: TEST_PASSWORDS.standard,
        mfa_code: totpCode(secret, step + 1),
        turnstile_token: TURNSTILE.VALID_TOKEN,
      })).json();
      expect((await inject("POST", `/api/v1/organizations/${orgAcc.orgId}/roles`, bearer(mfaLogin.access_token), body)).statusCode).toBe(201);

      const memberRole = await roleId(orgAcc.orgId, "member");
      const adminRole = await roleId(orgAcc.orgId, "admin");
      expect((await inject("PATCH", `/api/v1/organizations/${orgAcc.orgId}/roles/${adminRole}`, bearer(mfaLogin.access_token), { disabled: true })).json().code).toBe("ROLE_MOVE_REQUIRED");
      expect((await inject("PATCH", `/api/v1/organizations/${orgAcc.orgId}/roles/${adminRole}`, bearer(mfaLogin.access_token), { disabled: true, move_to: memberRole })).statusCode).toBe(200);
      expect((await inject("GET", `/api/v1/organizations/${orgAcc.orgId}/members/${adminMemberId}/access`, bearer(mfaLogin.access_token))).json().role).toBe("member");
    });
  });

  // ── Catalog ───────────────────────────────────────────────────────────────
  describe("permission catalog", () => {
    const register = (permissions: { key: string; description: string }[], key = TEST_PRODUCT_KEYS.fleetcores) =>
      inject("PUT", "/api/v1/catalog/fleetcores", { "x-product-key": key }, { permissions });
    const TRIPS = [{ key: "fleetcores:trips:create", description: "Create trips" }, { key: "fleetcores:trips:view", description: "See trips" }];

    it("checks the product key, prefix, adds immediately and queues removal pending admin approval", async () => {
      expect((await register(TRIPS, "wrong")).statusCode).toBe(401);
      expect((await register([{ key: "marketplace:orders:refund", description: "x" }])).json().code).toBe("CATALOG_BAD_KEY");
      expect((await register(TRIPS)).json()).toMatchObject({ status: "applied", added: ["fleetcores:trips:create", "fleetcores:trips:view"] });

      const role = await inject("POST", `/api/v1/organizations/${ORG}/roles`, adminAuth(), { scope: "fleetcores", name: "Dispatcher", permissions: ["fleetcores:trips:create", "fleetcores:trips:view"] });
      expect((await inject("PUT", `/api/v1/organizations/${ORG}/members/${ACCOUNTS.dispatcher.id}/roles/fleetcores`, adminAuth(), { role_id: role.json().role.id })).statusCode).toBe(200);

      const fleetcoresActive = (await loginAs(app, ACCOUNTS.dispatcher.zx, TEST_PASSWORDS.standard, "fleetcores")).json();
      expect(fleetcoresActive.claims.permissions).toContain("fleetcores:trips:create");

      // Removal queued pending platform admin
      expect((await register([TRIPS[1]])).statusCode).toBe(202);
      expect((await inject("GET", "/api/v1/auth/me", bearer(fleetcoresActive.access_token))).json().permissions).toContain("fleetcores:trips:create");
      const pending = (await inject("GET", "/api/v1/admin/catalog/versions?status=pending_approval", adminAuth())).json().versions;
      expect((await inject("POST", `/api/v1/admin/catalog/versions/${pending[0].id}/approve`, adminAuth())).statusCode).toBe(200);
      expect((await inject("GET", "/api/v1/auth/me", bearer(fleetcoresActive.access_token))).json().permissions).not.toContain("fleetcores:trips:create");

      // Rollback restores it
      const v1 = (await inject("GET", "/api/v1/admin/catalog/versions?product=fleetcores", adminAuth())).json().versions.find((v: any) => v.version === 1);
      expect((await inject("POST", `/api/v1/admin/catalog/versions/${v1.id}/rollback`, adminAuth())).json().version.added).toEqual(["fleetcores:trips:create"]);
    });
  });

  // ── MFA ───────────────────────────────────────────────────────────────────
  describe("MFA (authenticator app)", () => {
    it("accounts with MFA sign in with two steps and reject TOTP code replay", async () => {
      const orgAcc = await createOrgAccount();
      const { secret, step } = await enrol(orgAcc.headers);

      const login2 = (await loginAs(app, orgAcc.orgId)).json();
      expect(login2.mfa_required).toBe(true);
      expect(login2.access_token).toBeUndefined();
      expect((await inject("POST", "/api/v1/auth/mfa/verify", {}, { mfa_ticket: login2.mfa_ticket, code: totpCode(secret, step) })).statusCode).toBe(401);
      const done = await inject("POST", "/api/v1/auth/mfa/verify", {}, { mfa_ticket: login2.mfa_ticket, code: totpCode(secret, step + 1) });
      expect(done.statusCode).toBe(200);
      expect(done.json().access_token).toBeTruthy();
      expect(done.json().claims.mfa).toBe(true);
    });
  });
});
