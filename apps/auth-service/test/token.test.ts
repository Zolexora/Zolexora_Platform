import { describe, it, expect } from "vitest";
import { TokenService } from "../src/services/token.service.js";
import { TEST_ENV } from "./helpers/test-env.js";

describe("TokenService Unit Test Suite", () => {
  const secret = "unit-test-secret-0123456789abcdef0123456789ab";
  const tokenService = new TokenService(secret, 3600, undefined, TEST_ENV.AUTH_SIGNING_PRIVATE_KEY);

  it("1. Correctly signs and verifies HS256 admin/ticket JWT", () => {
    const token = tokenService.signJwt({ uid: "adm_1", email: "adm@zolexora.com", role: "superadmin", type: "platform_admin" });
    const result = tokenService.verifyAndDecode(token);
    expect(result.valid).toBe(true);
    expect(result.payload?.uid).toBe("adm_1");
    expect(result.payload?.type).toBe("platform_admin");
  });

  it("2. Rejects empty, malformed, or forged tokens", () => {
    expect(tokenService.verifyAndDecode("").valid).toBe(false);
    expect(tokenService.verifyAndDecode(null as any).valid).toBe(false);
    expect(tokenService.verifyAndDecode("invalid.token").valid).toBe(false);
    expect(tokenService.verifyAndDecode("usr_anything").valid).toBe(false);
    expect(tokenService.verifyAndDecode("a.b.c").valid).toBe(false);
  });

  it("3. Rejects alg=HS256 pretending to be type=account and ES256 without type=account", () => {
    const spoofed = tokenService.signJwt({ uid: "u1", type: "account" });
    expect(tokenService.verifyAndDecode(spoofed).reason).toBe("MALFORMED_PAYLOAD");

    const badEs = tokenService.signEs256({ uid: "adm", type: "platform_admin" }, 900);
    expect(tokenService.verifyAndDecode(badEs).reason).toBe("MALFORMED_PAYLOAD");
  });

  it("4. Signs and verifies ES256 unified account tokens and exposes JWKS", () => {
    const jwks = tokenService.jwks();
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0].alg).toBe("ES256");

    const token = tokenService.signEs256(
      {
        uid: "acc_1",
        type: "account",
        account_type: "organisation",
        zolexora_id: "denebpollux@zolexora.com",
        org_id: "denebpollux@zolexora.com",
        sid: "sid_1",
      },
      900,
    );
    const decoded = tokenService.verifyAndDecode(token);
    expect(decoded.valid).toBe(true);
    expect(decoded.payload?.type).toBe("account");
    expect(decoded.payload?.account_type).toBe("organisation");
    expect(decoded.payload?.org_id).toBe("denebpollux@zolexora.com");
  });

  it("5. Identifies expired tokens and enforces future iat skew limits", () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = tokenService.signJwt({ uid: "usr_expired", exp: now - 100, iat: now - 3600 });
    expect(tokenService.verifyAndDecode(expired).expired).toBe(true);

    const future = tokenService.signJwt({ uid: "usr_future", iat: now + 301, exp: now + 3600 });
    expect(tokenService.verifyAndDecode(future).futureIat).toBe(true);

    const withinSkew = tokenService.signJwt({ uid: "usr_skew", iat: now + 10, exp: now + 3600 });
    expect(tokenService.verifyAndDecode(withinSkew).valid).toBe(true);
    expect(tokenService.verifyAndDecode(withinSkew, { maxClockSkewSeconds: 5 }).futureIat).toBe(true);
  });

  it("6. Rejects tokens signed with a different secret or alg:none", () => {
    const other = new TokenService("another-secret-0123456789abcdef0123456789ab", 3600);
    expect(tokenService.verifyAndDecode(other.signJwt({ uid: "usr_x" })).reason).toBe("INVALID_SIGNATURE");

    const [, body] = tokenService.signJwt({ uid: "usr_x" }).split(".");
    const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    expect(tokenService.verifyAndDecode(`${noneHeader}.${body}.`).valid).toBe(false);
  });

  it("7. Mints platform_admin custom tokens with unique jti", () => {
    const a = tokenService.mintAdminCustomToken("adm_1", { zolexora_id: "admin@zolexora.com", role: "superadmin", permissions: ["*"] }, "adm@zolexora.com");
    const b = tokenService.mintAdminCustomToken("adm_1", { zolexora_id: "admin@zolexora.com", role: "superadmin", permissions: ["*"] }, "adm@zolexora.com");
    const da = tokenService.verifyAndDecode(a).payload!;
    const db = tokenService.verifyAndDecode(b).payload!;
    expect(da.type).toBe("platform_admin");
    expect(da.jti).not.toBe(db.jti);
  });
});
