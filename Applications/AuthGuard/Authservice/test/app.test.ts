import { TURNSTILE, buildTestApp, testTokens } from "./helpers/fakes.js";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { FastifyInstance } from "fastify";
import { InMemoryAuthRepository, SEED, TEST_PASSWORDS } from "./helpers/in-memory-auth.repository.js";
import { CONSTANTS } from "../src/config/constants.js";
import { bearerFor } from "./helpers/business.js";

describe("Applications/AuthGuard/Authservice integration tests (v2 unified)", () => {
  let app: FastifyInstance;
  let repo: InMemoryAuthRepository;

  beforeAll(async () => {
    repo = new InMemoryAuthRepository();
    app = await buildTestApp(repo);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /api/v1/health returns ok", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe(CONSTANTS.SERVICE_NAME);
  });

  it("GET /openapi.json and /docs return OpenAPI 3.1 spec", async () => {
    const res = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(res.statusCode).toBe(200);
    expect(res.json().openapi).toBe("3.1.0");

    const docs = await app.inject({ method: "GET", url: "/docs", headers: { accept: "application/json" } });
    expect(docs.statusCode).toBe(200);
  });

  it("Track 2 old /api/v1/auth/employee/login endpoint is removed (404)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/employee/login",
      payload: { user_id_or_email: "dispatcher@zolexora.com", password: TEST_PASSWORDS.standard, turnstile_token: TURNSTILE.VALID_TOKEN },
    });
    expect(res.statusCode).toBe(404);
  });

  it("POST /api/v1/auth/admin/signup returns 403 AUTH_ADMIN_SIGNUP_FORBIDDEN", async () => {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/admin/signup", payload: { email: "evil@zolexora.com" } });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("AUTH_ADMIN_SIGNUP_FORBIDDEN");
  });

  it("Storage avatars, logos, and private KYC documents work with unified sessions", async () => {
    const userHdr = await bearerFor(app, "consumer@clarityfi.app");
    const orgHdr = await bearerFor(app, SEED.defaultOrg);

    const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")}`;
    const pdf = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n").toString("base64")}`;

    const avatarRes = await app.inject({
      method: "POST",
      url: "/api/v1/storage/avatars/upload",
      headers: { ...userHdr, "x-zolexora-id": SEED.consumerZxId },
      payload: { file: png },
    });
    expect(avatarRes.statusCode).toBe(200);
    expect(avatarRes.json().url).toContain("f_auto,q_auto");

    const logoRes = await app.inject({
      method: "POST",
      url: "/api/v1/storage/logos/upload",
      headers: { ...orgHdr, "x-organisation-id": SEED.defaultOrg },
      payload: { file: png },
    });
    expect(logoRes.statusCode).toBe(200);
    expect(logoRes.json().url).toContain("f_auto,q_auto");

    const kycRes = await app.inject({
      method: "POST",
      url: "/api/v1/storage/kyc/upload",
      headers: { ...userHdr, "x-organisation-id": SEED.defaultOrg },
      payload: { document_type: "passport", file: pdf },
    });
    expect(kycRes.statusCode).toBe(201);
    const kycData = kycRes.json();

    const signedRes = await app.inject({
      method: "POST",
      url: "/api/v1/storage/kyc/signed-url",
      headers: userHdr,
      payload: { document_id: kycData.document_id, expiry_seconds: 600 },
    });
    expect(signedRes.statusCode).toBe(200);
    expect(signedRes.json().signed_url).toContain("X-Amz-Signature=");

    const anonRes = await app.inject({
      method: "POST",
      url: "/api/v1/storage/kyc/signed-url",
      payload: { document_id: kycData.document_id },
    });
    expect(anonRes.statusCode).toBe(401);
  });
});
