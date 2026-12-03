import React, { useState } from "react";
import type { Auth } from "firebase/auth";
import { getMyAccountUrl, startOAuthSignIn as launchOAuth } from "@zolexora/auth-client";
import { useAuth } from "@zolexora/auth-client/react";
import { Card, Message, styles } from "./ui";

export interface PublicSignInProps {
  /** Zolexora auth service public URL (kept optional for backward compatibility). */
  authUrl?: string;
  /** Cloudflare Turnstile site key (kept optional for backward compatibility). */
  turnstileSiteKey?: string;
  /** Firebase Auth reference (kept optional for backward compatibility). */
  firebaseAuth?: Auth | (() => Auth);
  /** Central myaccount.zolexora.com URL override. */
  myAccountUrl?: string;
  /** OAuth callback URL override (defaults to current origin + /auth/callback). */
  redirectUri?: string;
  /** Optional home/back URL shown above the card title. */
  backHref?: string;
  /** Optional click handler for back navigation. */
  onBack?: () => void;
  /** Shown under the first title, e.g. "Zolexora Shop". */
  brand: string;
  /** Button colour. */
  accent?: string;
  /** Called if sign-in completes inline (kept for prop compatibility). */
  onSignedIn?: () => void;
}

/**
 * Unified Zolexora Account OAuth2 PKCE launch card for Marketplace web apps.
 * Authentication, onboarding, KYC/KYB, and custom @zolexora.com handles live centrally
 * on myaccount.zolexora.com.
 */
export function PublicSignIn({
  myAccountUrl,
  redirectUri,
  backHref = "/",
  onBack,
  brand,
  accent = "#111827",
}: PublicSignInProps) {
  const authCtx = useAuth();
  const [busyMode, setBusyMode] = useState<"login" | "signup" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const portalUrl = getMyAccountUrl(myAccountUrl);

  const launch = async (mode: "login" | "signup") => {
    setBusyMode(mode);
    setError(null);
    try {
      const targetRedirect =
        redirectUri ||
        (typeof window !== "undefined" ? `${window.location.origin}/auth/callback` : "/auth/callback");
      if (authCtx?.startOAuthSignIn && !myAccountUrl) {
        await authCtx.startOAuthSignIn({ redirectUri: targetRedirect, mode });
      } else {
        await launchOAuth({
          product: "marketplace",
          myAccountUrl: portalUrl,
          redirectUri: targetRedirect,
          mode,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start Zolexora Account sign-in.");
      setBusyMode(null);
    }
  };

  return (
    <Card title={`Sign in to ${brand}`} subtitle="Use your Zolexora Account on myaccount.zolexora.com">
      <div style={{ marginBottom: 14 }}>
        {onBack ? (
          <button type="button" style={styles.link} onClick={onBack}>
            ← Back to Home
          </button>
        ) : (
          <a href={backHref} style={styles.link}>
            ← Back to Home
          </a>
        )}
      </div>

      <Message error={error} />

      <div style={{ display: "grid", gap: 10 }}>
        <button
          type="button"
          style={{ ...styles.button, background: accent }}
          disabled={busyMode !== null}
          onClick={() => void launch("login")}
        >
          {busyMode === "login" ? "Redirecting…" : "Continue with Zolexora Account"}
        </button>

        <button
          type="button"
          style={styles.ghost}
          disabled={busyMode !== null}
          onClick={() => void launch("signup")}
        >
          {busyMode === "signup" ? "Redirecting…" : "Create Zolexora Account"}
        </button>
      </div>

      <div style={{ ...styles.row, justifyContent: "center", marginTop: 18 }}>
        <a
          href={`${portalUrl}/profile`}
          target="_blank"
          rel="noreferrer"
          style={styles.link}
        >
          Manage profile &amp; verification on myaccount.zolexora.com
        </a>
      </div>
    </Card>
  );
}
