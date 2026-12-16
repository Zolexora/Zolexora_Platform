const PKCE_STORAGE_KEY = "zolexora_oauth_pkce_v2";
// Client-side verifier stays in tab-scoped sessionStorage; bound pending OAuth flow to 30 minutes.
const PKCE_PENDING_TTL_MS = 30 * 60 * 1000;

export interface PKCEPendingState {
  verifier: string;
  state: string;
  product: string;
  redirectUri: string;
  createdAt: number;
  authMode?: "account" | "platform_admin";
}

export interface StartOAuthOptions {
  product: string;
  myAccountUrl?: string;
  redirectUri?: string;
  returnTo?: string;
  mode?: "login" | "signup";
  authMode?: "account" | "platform_admin";
  prompt?: "login";
}

export interface CompleteOAuthOptions {
  authUrl: string;
  code: string;
  state?: string | null;
  redirectUri?: string;
  fetchImpl?: typeof fetch;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomBase64Url(byteLength = 48): string {
  const buf = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues !== "function") {
    throw new Error("Web Crypto API is required for OAuth2 PKCE.");
  }
  globalThis.crypto.getRandomValues(buf);
  return toBase64Url(buf);
}

export async function sha256Base64Url(verifier: string): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== "function") {
    throw new Error("Web Crypto SubtleCrypto is required for OAuth2 PKCE.");
  }
  const encoded = new TextEncoder().encode(verifier);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return toBase64Url(new Uint8Array(digest));
}

export function getMyAccountUrl(explicitUrl?: string): string {
  if (explicitUrl && explicitUrl.trim()) {
    return normalizeMyAccountUrl(explicitUrl);
  }
  if (typeof window !== "undefined") {
    const envObj = (window as { __ENV__?: Record<string, string | undefined> }).__ENV__;
    const configured =
      envObj?.MYACCOUNT_PUBLIC_URL ||
      envObj?.VITE_MYACCOUNT_PUBLIC_URL ||
      envObj?.NEXT_PUBLIC_MYACCOUNT_URL;
    if (configured && configured.trim()) {
      return normalizeMyAccountUrl(configured);
    }
  }
  throw new Error("MYACCOUNT_PUBLIC_URL is not set in Infisical for this product.");
}

function normalizeMyAccountUrl(value: string): string {
  return value
    .trim()
    .replace(/^(https?:\/\/)127\.0\.0\.1(?=[:/]|$)/, "$1localhost")
    .replace(/\/+$/, "");
}

export async function buildOAuthAuthorizeUrl(opts: StartOAuthOptions): Promise<{
  url: string;
  state: string;
  redirectUri: string;
}> {
  const myAccountBase = getMyAccountUrl(opts.myAccountUrl);
  const defaultRedirect =
    typeof window !== "undefined" ? `${window.location.origin}/auth/callback` : "";
  const redirectUri = opts.redirectUri || defaultRedirect;
  if (!redirectUri) {
    throw new Error("redirectUri is required outside a browser environment.");
  }

  const verifier = randomBase64Url(48);
  const challenge = await sha256Base64Url(verifier);
  const state = randomBase64Url(24);

  if (typeof sessionStorage !== "undefined") {
    const pending: PKCEPendingState = {
      verifier,
      state,
      product: opts.product,
      redirectUri,
      createdAt: Date.now(),
      authMode: opts.authMode ?? "account",
    };
    sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pending));
  }

  const authPage = opts.authMode === "platform_admin" ? "/admin-authentication" : "/authentication";
  const dest = new URL(`${myAccountBase}${authPage}`);
  dest.searchParams.set("product", opts.product);
  dest.searchParams.set("redirect_uri", redirectUri);
  dest.searchParams.set("code_challenge", challenge);
  dest.searchParams.set("code_challenge_method", "S256");
  dest.searchParams.set("state", state);
  if (opts.returnTo) dest.searchParams.set("return_to", opts.returnTo);
  if (opts.mode) dest.searchParams.set("mode", opts.mode);
  if (opts.prompt) dest.searchParams.set("prompt", opts.prompt);
  return { url: dest.toString(), state, redirectUri };
}

export async function startOAuthSignIn(opts: StartOAuthOptions): Promise<string> {
  const { url } = await buildOAuthAuthorizeUrl(opts);
  if (typeof window !== "undefined" && typeof window.location?.assign === "function") {
    window.location.assign(url);
  }
  return url;
}

export async function startAdminOAuthSignIn(opts: Omit<StartOAuthOptions, "authMode" | "mode">): Promise<string> {
  const { url } = await buildOAuthAuthorizeUrl({ ...opts, authMode: "platform_admin" });
  if (typeof window !== "undefined" && typeof window.location?.assign === "function") {
    window.location.assign(url);
  }
  return url;
}

async function completeOAuthGrant<T>(opts: CompleteOAuthOptions, path: string, expectedMode: "account" | "platform_admin"): Promise<T> {
  if (!opts.code) throw new Error("Authorization code is missing.");

  let verifier = "";
  let storedRedirect = opts.redirectUri;
  if (typeof sessionStorage !== "undefined") {
    const raw = sessionStorage.getItem(PKCE_STORAGE_KEY);
    if (!raw) {
      throw new Error("Missing PKCE session state. Please start sign-in again.");
    }
    const parsed = JSON.parse(raw) as PKCEPendingState;
    // Do not consume legitimate pending PKCE state if a forged callback arrives with a wrong state.
    if (!opts.state || parsed.state !== opts.state) {
      throw new Error("OAuth state mismatch. Please start sign-in again.");
    }
    try {
      const stateAge = Date.now() - parsed.createdAt;
      if (!Number.isFinite(parsed.createdAt) || stateAge < 0 || stateAge > PKCE_PENDING_TTL_MS) {
        throw new Error("OAuth sign-in expired. Please start sign-in again.");
      }
      if ((parsed.authMode ?? "account") !== expectedMode) {
        throw new Error("OAuth authentication track mismatch. Please start sign-in again.");
      }
      if (expectedMode === "platform_admin" && parsed.product !== "zolexora-admincore") {
        throw new Error("Admin sign-in is only available for Admincore.");
      }
      verifier = parsed.verifier;
      if (opts.redirectUri && opts.redirectUri !== parsed.redirectUri) {
        throw new Error("OAuth redirect URI mismatch. Please start sign-in again.");
      }
      storedRedirect = opts.redirectUri || parsed.redirectUri;
    } finally {
      sessionStorage.removeItem(PKCE_STORAGE_KEY);
    }
  }
  if (!verifier || !storedRedirect) {
    throw new Error("Invalid OAuth PKCE verifier or redirect_uri.");
  }

  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const base = opts.authUrl.replace(/\/+$/, "");
  let res: Response;
  try {
    res = await fetchFn(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: opts.code,
        code_verifier: verifier,
        redirect_uri: storedRedirect,
      }),
    });
  } catch {
    throw new Error("Unable to reach Zolexora AuthGuard. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error?.message || `OAuth token exchange failed (${res.status})`);
  }
  return data as T;
}

export function completeOAuthSignIn<T = any>(opts: CompleteOAuthOptions): Promise<T> {
  return completeOAuthGrant<T>(opts, "/api/v1/oauth/token", "account");
}

export function completeAdminOAuthSignIn<T = any>(opts: CompleteOAuthOptions): Promise<T> {
  return completeOAuthGrant<T>(opts, "/api/v1/auth/admin/oauth/token", "platform_admin");
}
