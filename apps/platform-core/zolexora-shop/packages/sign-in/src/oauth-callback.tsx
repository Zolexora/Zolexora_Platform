import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "@zolexora/auth-client/react";
import { Card, Message, styles } from "./ui";

export interface OAuthCallbackProps {
  brand?: string;
  accent?: string;
  authPath?: string;
  homePath?: string;
  redirectUri?: string;
  onSignedIn?: () => void;
}

export function OAuthCallback({
  brand = "Zolexora",
  accent = "#111827",
  authPath = "/auth",
  homePath = "/",
  redirectUri,
  onSignedIn,
}: OAuthCallbackProps) {
  const { completeOAuthSignIn } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
    const code = params.get("code");
    const state = params.get("state");
    const oauthErr = params.get("error");

    if (oauthErr) {
      setError(oauthErr);
      return;
    }
    if (!code) {
      setError("Missing authorization code. Please sign in again.");
      return;
    }
    if (!completeOAuthSignIn) {
      setError("OAuth sign-in is not configured in this application.");
      return;
    }

    const callbackUri =
      redirectUri || (typeof window !== "undefined" ? `${window.location.origin}/auth/callback` : "");

    (async () => {
      try {
        await completeOAuthSignIn(code, state, callbackUri);
        onSignedIn?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Sign-in callback failed.");
      }
    })();
  }, [completeOAuthSignIn, redirectUri, onSignedIn]);

  return (
    <Card
      title={error ? "Sign-in could not be completed" : "Completing sign-in…"}
      subtitle={error ? undefined : `Connecting your Zolexora Account to ${brand}`}
    >
      <Message error={error} />
      {error && (
        <div style={{ display: "flex", gap: 8 }}>
          <a
            href={authPath}
            style={{ ...styles.button, background: accent, textAlign: "center", textDecoration: "none" }}
          >
            Try again
          </a>
          <a
            href={homePath}
            style={{ ...styles.ghost, textAlign: "center", textDecoration: "none" }}
          >
            Home
          </a>
        </div>
      )}
    </Card>
  );
}
