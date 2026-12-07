import { describe, it, expect, afterEach } from "vitest";
import { getAuthBaseUrl, getPublicEnv, getTurnstileSiteKey } from "./env";

describe("Myaccount env helpers", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    globalThis.window = originalWindow;
  });

  it("reads trimmed values from window.__ENV__", () => {
    (globalThis as any).window = {
      __ENV__: {
        AUTH_SERVICE_PUBLIC_URL: " https://auth.zolexora.com/ ",
        MYACCOUNT_TURNSTILE_SITE_KEY: "0x4AAAAAAA",
      },
      location: { protocol: "https:", hostname: "myaccount.zolexora.com" },
    };

    expect(getPublicEnv("AUTH_SERVICE_PUBLIC_URL")).toBe("https://auth.zolexora.com/");
    expect(getAuthBaseUrl()).toBe("https://auth.zolexora.com");
    expect(getTurnstileSiteKey()).toBe("0x4AAAAAAA");
  });

  it("fails when the AuthService URL is missing from Infisical", () => {
    (globalThis as any).window = {
      __ENV__: {},
      location: { protocol: "https:", hostname: "myaccount.zolexora.com" },
    };

    expect(() => getAuthBaseUrl()).toThrow(/AUTH_SERVICE_PUBLIC_URL/);
  });
});
