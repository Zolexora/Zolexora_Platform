import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  buildOAuthAuthorizeUrl,
  completeOAuthSignIn,
  getMyAccountUrl,
  sha256Base64Url,
} from "../src/oauth/index.js";

describe("OAuth2 PKCE helpers", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("uses localhost as the canonical local MyAccount hostname", () => {
    expect(getMyAccountUrl("http://127.0.0.1:3082")).toBe("http://localhost:3082");
  });

  it("builds a PKCE S256 authorize URL and completes the token exchange", async () => {
    const built = await buildOAuthAuthorizeUrl({
      myAccountUrl: "https://myaccount.zolexora.com",
      product: "fleetcores",
      redirectUri: "https://tms.zolexora.com/auth/callback",
      returnTo: "https://tms.zolexora.com/",
    });

    const parsed = new URL(built.url);
    expect(parsed.origin + parsed.pathname).toBe("https://myaccount.zolexora.com/authentication");
    expect(parsed.searchParams.get("product")).toBe("fleetcores");
    expect(parsed.searchParams.get("redirect_uri")).toBe("https://tms.zolexora.com/auth/callback");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("state")).toBe(built.state);

    const stored = JSON.parse(sessionStorage.getItem("zolexora_oauth_pkce_v2")!);
    expect(await sha256Base64Url(stored.verifier)).toBe(parsed.searchParams.get("code_challenge"));

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true, access_token: "es256.jwt", refresh_token: "ref_1" }), { status: 200 }),
    );
    const exchanged = await completeOAuthSignIn({
      authUrl: "https://auth.zolexora.com",
      code: "code_123",
      state: built.state,
    });
    expect(exchanged.access_token).toBe("es256.jwt");
    expect(sessionStorage.getItem("zolexora_oauth_pkce_v2")).toBeNull();
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      grant_type: "authorization_code",
      code: "code_123",
      code_verifier: stored.verifier,
      redirect_uri: "https://tms.zolexora.com/auth/callback",
    });
  });

  it("rejects mismatched OAuth state", async () => {
    await buildOAuthAuthorizeUrl({
      myAccountUrl: "https://myaccount.zolexora.com",
      product: "fleetcores",
      redirectUri: "https://tms.zolexora.com/auth/callback",
    });
    await expect(
      completeOAuthSignIn({
        authUrl: "https://auth.zolexora.com",
        code: "code_123",
        state: "tampered_state",
      }),
    ).rejects.toThrow("state mismatch");
  });

  it("allows PKCE exchange when sign-in finishes after 10+ minutes idle and rejects after 24 hours", async () => {
    const startMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(startMs);
    const built = await buildOAuthAuthorizeUrl({
      myAccountUrl: "https://myaccount.zolexora.com",
      product: "fleetcores",
      redirectUri: "https://tms.zolexora.com/auth/callback",
    });

    // 2 hours later (would previously fail the 10-minute PKCE window)
    nowSpy.mockReturnValue(startMs + 2 * 60 * 60 * 1000);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true, access_token: "es256.jwt", refresh_token: "ref_1" }), { status: 200 }),
    );
    const exchanged = await completeOAuthSignIn({
      authUrl: "https://auth.zolexora.com",
      code: "code_after_idle",
      state: built.state,
    });
    expect(exchanged.access_token).toBe("es256.jwt");

    // Start a fresh flow and advance past 24 hours
    nowSpy.mockReturnValue(startMs);
    const expiredFlow = await buildOAuthAuthorizeUrl({
      myAccountUrl: "https://myaccount.zolexora.com",
      product: "fleetcores",
      redirectUri: "https://tms.zolexora.com/auth/callback",
    });
    nowSpy.mockReturnValue(startMs + 25 * 60 * 60 * 1000);
    await expect(
      completeOAuthSignIn({
        authUrl: "https://auth.zolexora.com",
        code: "code_too_old",
        state: expiredFlow.state,
      }),
    ).rejects.toThrow("OAuth sign-in expired");
  });
});
