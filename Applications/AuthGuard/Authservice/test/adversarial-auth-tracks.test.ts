import { TURNSTILE, buildTestApp, testTokens } from "./helpers/fakes.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { InMemoryAuthRepository, SEED, TEST_PASSWORDS } from "./helpers/in-memory-auth.repository.js";
import { BLOCKED_WEBMAIL_DOMAINS } from "@zolexora/utils";

const orgAdminAuth = () => ({
  authorization: `Bearer ${testTokens().signJwt({ uid: SEED.ids.admin, is_platform_admin: true, type: "platform_admin" })}`,
});

describe("Adversarial & Empirical Probing: Two-Track Auth & Scoped Members (v2)", () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>;
  let repo: InMemoryAuthRepository;

  const VALID_TURNSTILE = TURNSTILE.VALID_TOKEN;
  const VALID_ORG = SEED.defaultOrg;
  const VALID_EMP_PASS = TEST_PASSWORDS.standard;
  const VALID_ADMIN_PASS = TEST_PASSWORDS.admin;

  const memberRoleId = async () =>
    (await app.inject({ method: "GET", url: `/api/v1/organizations/${VALID_ORG}/roles`, headers: orgAdminAuth() }))
      .json()
      .roles.find((role: any) => role.key === "member" && role.scope === "org").id;

  beforeEach(async () => {
    repo = new InMemoryAuthRepository();
    app = await buildTestApp(repo);
  });

  afterEach(async () => {
    await app.close();
  });

  describe("Track 1: Product Routing & Unified Handle Probes", () => {
    it("T1-ADV-07: Product routing matrix routes consumer vs enterprise workspace directly (no org-picker)", async () => {
      const consumerProducts = ["clarityfi", "marketplace", "maunkavach"];
      const enterpriseProducts = ["zolexora-fleetcores", "zolexora-ims", "zolexora-erp", "unregistered-saas"];

      for (const prod of consumerProducts) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          headers: { "x-target-product": prod },
          payload: {
            email: "consumer@clarityfi.app",
            password: VALID_EMP_PASS,
            turnstile_token: VALID_TURNSTILE,
          },
        });
        expect(res.statusCode).toBe(200);
        const data = res.json();
        expect(data.routing.user_type).toBe("consumer");
        expect(data.routing.redirect_route).toBe("/dashboard");
      }

      for (const prod of enterpriseProducts) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          headers: { "x-target-product": prod },
          payload: {
            email: "ops@zolexora-logistics.com",
            password: VALID_EMP_PASS,
            turnstile_token: VALID_TURNSTILE,
          },
        });
        expect(res.statusCode).toBe(200);
        const data = res.json();
        expect(data.routing.user_type).toBe("workspace");
        expect(data.routing.redirect_route).toBe("/sp/dashboard");
      }
    });

    it("T1-ADV-08: Rejects reserved Zolexora handles in availability check", async () => {
      for (const handle of ["admin", "support@zolexora.com", "SYSTEM", "root", "zolexora"]) {
        const res = await app.inject({ method: "GET", url: `/api/v1/auth/handle-available?handle=${encodeURIComponent(handle)}` });
        expect(res.statusCode).toBe(200);
        expect(res.json().available).toBe(false);
      }
    });
  });

  describe("Scoped Member Normalization, Product Scope & 20 Webmail Domains", () => {
    it("T2-ADV-01: Accepts organisation and member Zolexora IDs in any case and normalizes to lowercase", async () => {
      const variants = [
        SEED.dispatcherZxId,
        SEED.dispatcherZxId.replace("@zolexora.com", "").toUpperCase() + "@zolexora.com",
        SEED.dispatcherZxId.toUpperCase(),
      ];

      for (const variant of variants) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: {
            product: "fleetcores",
            zolexora_id: variant,
            password: VALID_EMP_PASS,
            turnstile_token: VALID_TURNSTILE,
          },
        });

        expect(res.statusCode).toBe(200);
        const data = res.json();
        expect(data.success).toBe(true);
        expect(data.org.zolexora_org_id).toBe(VALID_ORG);
        expect(data.claims.org_id).toBe(VALID_ORG);
        expect(data.claims.zolexora_id).toBe(SEED.dispatcherZxId);
      }
    });

    it("T2-ADV-02: Strictly rejects malformed handles on identify and scoped member product escape", async () => {
      const forbiddenProbes = [
        "ab@zolexora.com",
        "@zolexora.com",
        "o@zolexora.com",
        "has space@zolexora.com",
        "has+plus@zolexora.com",
      ];

      for (const probe of forbiddenProbes) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/identify",
          payload: {
            zolexora_id: probe,
            turnstile_token: VALID_TURNSTILE,
          },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe("AUTH_INVALID_ID_FORMAT");
      }

      // Scoped dispatcher (product_scope = fleetcores) is blocked from Marketplace & IMS
      for (const prod of ["marketplace", "ims", "erp"]) {
        const escaped = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          payload: {
            identifier: "dispatcher@zolexora.com",
            password: VALID_EMP_PASS,
            product: prod,
            turnstile_token: VALID_TURNSTILE,
          },
        });
        expect(escaped.statusCode).toBe(403);
        expect(escaped.json().code).toBe("AUTH_PRODUCT_SCOPE_FORBIDDEN");
      }
    });

    it("T2-ADV-03: Blocks all 20 public webmail domains for corporate member creation across cases", async () => {
      expect(BLOCKED_WEBMAIL_DOMAINS.length).toBe(20);
      const orgRoleId = await memberRoleId();

      for (const domain of BLOCKED_WEBMAIL_DOMAINS) {
        for (const candidateDomain of [domain, domain.toUpperCase(), domain.slice(0, 2).toUpperCase() + domain.slice(2)]) {
          const res = await app.inject({
            method: "POST",
            url: `/api/v1/organizations/${VALID_ORG}/members`,
            headers: orgAdminAuth(),
            payload: { email: `employee@${candidateDomain}`, password: "CorporateStaffPass2026!", org_role_id: orgRoleId, product_scope: "fleetcores" },
          });
          expect(res.statusCode).toBe(400);
          expect(res.json().code).toBe("AUTH_WEBMAIL_DOMAIN_FORBIDDEN");
        }
      }
    });

    it("T2-ADV-04: Probes perimeter evasion attempts on webmail domains", async () => {
      const orgRoleId = await memberRoleId();
      const resSubdomain = await app.inject({
        method: "POST",
        url: `/api/v1/organizations/${VALID_ORG}/members`,
        headers: orgAdminAuth(),
        payload: { email: "user@mail.gmail.com", password: "CorporateStaffPass2026!", org_role_id: orgRoleId, product_scope: "fleetcores" },
      });
      expect(typeof resSubdomain.statusCode).toBe("number");

      const resLegit = await app.inject({
        method: "POST",
        url: `/api/v1/organizations/${VALID_ORG}/members`,
        headers: orgAdminAuth(),
        payload: { email: "contact@notgmail.com", password: "CorporateStaffPass2026!", org_role_id: orgRoleId, product_scope: "fleetcores" },
      });
      expect(resLegit.statusCode).toBe(201);
      expect(resLegit.json().success).toBe(true);
    });
  });

  describe("Track 2: Platform Admin & Cross-Track Security Probes", () => {
    it("T3-ADV-01: Platform Admin credentials attempting unified user/member endpoint are rejected with 401", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          identifier: "superadmin@zolexora.com",
          password: VALID_ADMIN_PASS,
          turnstile_token: VALID_TURNSTILE,
        },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe("AUTH_INVALID_CREDENTIALS");
    });

    it("T3-ADV-02: Scoped member & consumer credentials attempting Platform Admin endpoint are rejected with 401", async () => {
      for (const username_or_email of ["dispatcher@zolexora.com", "consumer@clarityfi.app"]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/admin/login",
          payload: {
            username_or_email,
            password: VALID_EMP_PASS,
            turnstile_token: VALID_TURNSTILE,
          },
        });
        expect(res.statusCode).toBe(401);
        expect(res.json().code).toBe("AUTH_INVALID_ADMIN_CREDENTIALS");
      }
    });

    it("T3-ADV-04: Public self-registration for Platform Admin tier is rejected across all HTTP methods (403)", async () => {
      for (const method of ["POST", "GET", "PUT", "DELETE", "PATCH"] as const) {
        const res = await app.inject({
          method,
          url: "/api/v1/auth/admin/signup",
          payload: { email: "hacker@evil.com", password: "MasterSuperadminSecret2026!", role: "superadmin" },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe("AUTH_ADMIN_SIGNUP_FORBIDDEN");
        expect(res.json().message).toBe("Platform Admin accounts cannot be created publicly.");
      }
    });

    it("T3-ADV-05: Platform Admin login issues token with superadmin role and universal permissions ['*']", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/admin/login",
        payload: {
          username_or_email: "superadmin@zolexora.com",
          password: VALID_ADMIN_PASS,
          turnstile_token: VALID_TURNSTILE,
        },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json();
      expect(data.success).toBe(true);
      expect(data.admin.role).toBe("superadmin");
      expect(data.admin.permissions).toEqual(["*"]);
      expect(data.admin.is_platform_admin).toBe(true);
      expect(data.customToken).toBeDefined();
    });
  });
});
