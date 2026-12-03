import React, { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { mobileConfig, storeSessionToken } from "./session";
import { TurnstileWebView } from "./turnstile";

type Step = "identifier" | "password" | "mfa" | "create_account" | "reset" | "reset_confirm";

async function post<T = any>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${mobileConfig().authServiceUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.message || data.error?.message || "Something went wrong.");
  }
  return data;
}

/**
 * Unified v2 Track 1 sign-in for marketplace mobile apps:
 * - Identify by email, mobile phone, or custom @zolexora.com ID
 * - Password + optional TOTP MFA (works for personal, organisation, and scoped member accounts)
 * - Account creation & profile management open centrally on myaccount.zolexora.com
 */
export function MobileSignIn({
  brand,
  accent = "#111827",
  onSignedIn,
}: {
  brand: string;
  accent?: string;
  onSignedIn: () => void;
}) {
  const config = mobileConfig();
  const [step, setStep] = useState<Step>("identifier");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [mfaTicket, setMfaTicket] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
      setTurnstileToken("");
      setTurnstileKey((k) => k + 1);
    }
  };

  const done = async (data: { access_token?: string; customToken?: string }) => {
    const token = data.access_token || data.customToken;
    if (!token) throw new Error("Sign-in failed.");
    await storeSessionToken(token);
    onSignedIn();
  };

  const restart = () => {
    setStep("identifier");
    setPassword("");
    setCode("");
    setMfaTicket("");
    setError(null);
  };

  const openMyAccount = (path = "/authentication?mode=signup&product=marketplace") => {
    void Linking.openURL(`${config.myAccountUrl}${path}`).catch(() => {
      setError(`Could not open ${config.myAccountUrl}`);
    });
  };

  const turnstile = (action: string) => (
    <TurnstileWebView
      key={turnstileKey}
      siteKey={config.turnstileSiteKey}
      action={action}
      baseUrl={config.authServiceUrl}
      onToken={setTurnstileToken}
    />
  );

  const field = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    props: Partial<React.ComponentProps<typeof TextInput>> = {},
  ) => (
    <View style={{ marginBottom: 12 }}>
      <Text style={{ fontSize: 12, fontWeight: "600", color: "#374151", marginBottom: 4 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        style={{
          borderWidth: 1,
          borderColor: "#E5E7EB",
          borderRadius: 10,
          padding: 12,
          fontSize: 15,
          backgroundColor: "#F9FAFB",
        }}
        {...props}
      />
    </View>
  );

  const button = (label: string, onPress: () => void, disabled = false) => (
    <TouchableOpacity
      onPress={onPress}
      disabled={busy || disabled}
      style={{
        backgroundColor: accent,
        borderRadius: 10,
        padding: 14,
        alignItems: "center",
        opacity: busy || disabled ? 0.6 : 1,
      }}
    >
      {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ color: "#fff", fontWeight: "700" }}>{label}</Text>}
    </TouchableOpacity>
  );

  const link = (label: string, onPress: () => void) => (
    <TouchableOpacity onPress={onPress} style={{ paddingVertical: 12, alignItems: "center" }}>
      <Text style={{ color: "#4B5563", textDecorationLine: "underline" }}>{label}</Text>
    </TouchableOpacity>
  );

  let title = "Sign in with Zolexora Account";
  let body: React.ReactNode = null;
  switch (step) {
    case "identifier":
      body = (
        <>
          {field("Email, mobile, or @zolexora.com ID", identifier, setIdentifier, {
            keyboardType: "email-address",
            autoComplete: "email",
            placeholder: "you@example.com or name@zolexora.com",
          })}
          {turnstile("track1-public-continue")}
          {button(
            "Continue",
            () =>
              run(async () => {
                const data = await post<{ exists?: boolean; next?: string }>("/api/v1/auth/identify", {
                  identifier: identifier.trim(),
                  turnstile_token: turnstileToken,
                });
                setStep(data.exists || data.next === "password" ? "password" : "create_account");
              }),
            !turnstileToken || !identifier.trim(),
          )}
          {link("Create or manage account on myaccount.zolexora.com", () => openMyAccount())}
        </>
      );
      break;
    case "password":
      title = "Enter your password";
      body = (
        <>
          {field("Password", password, setPassword, { secureTextEntry: true, autoComplete: "current-password" })}
          {turnstile("track1-public-login")}
          {button(
            "Sign in",
            () =>
              run(async () => {
                const res = await post<any>("/api/v1/auth/login", {
                  identifier: identifier.trim(),
                  password,
                  product: "marketplace",
                  turnstile_token: turnstileToken,
                });
                if (res.mfa_required && res.mfa_ticket) {
                  setMfaTicket(res.mfa_ticket);
                  setCode("");
                  setStep("mfa");
                  return;
                }
                await done(res);
              }),
            !turnstileToken || !password,
          )}
          {link("Forgot password?", () => {
            setError(null);
            setStep("reset");
          })}
          {link("Use a different account", restart)}
        </>
      );
      break;
    case "mfa":
      title = "Two-factor verification";
      body = (
        <>
          <Text style={{ color: "#6B7280", marginBottom: 12 }}>
            Enter the 6-digit code from your authenticator app
          </Text>
          {field("Authenticator code", code, setCode, {
            keyboardType: "number-pad",
            autoComplete: "one-time-code",
          })}
          {button(
            "Verify & Sign in",
            () =>
              run(async () => {
                const res = await post<any>("/api/v1/auth/mfa/verify", {
                  mfa_ticket: mfaTicket,
                  code: code.trim(),
                });
                await done(res);
              }),
            !code.trim(),
          )}
          {link("Start over", restart)}
        </>
      );
      break;
    case "create_account":
      title = "Create your Zolexora Account";
      body = (
        <>
          <Text style={{ color: "#6B7280", marginBottom: 16, textAlign: "center" }}>
            No Zolexora account was found for {identifier.trim()}. Create your personal or business account on
            myaccount.zolexora.com, then sign in here.
          </Text>
          {button("Continue on myaccount.zolexora.com", () => openMyAccount())}
          {link("Back to sign in", restart)}
        </>
      );
      break;
    case "reset":
      title = "Reset your password";
      body = (
        <>
          {field("Email", identifier, setIdentifier, { keyboardType: "email-address", autoComplete: "email" })}
          {turnstile("track1-public-reset-password")}
          {button(
            "Send code",
            () =>
              run(async () => {
                await post("/api/v1/auth/public/reset-password", {
                  email: identifier.trim(),
                  turnstile_token: turnstileToken,
                });
                setPassword("");
                setStep("reset_confirm");
              }),
            !turnstileToken || !identifier.trim(),
          )}
          {link("Back to sign in", restart)}
        </>
      );
      break;
    case "reset_confirm":
      title = "Choose a new password";
      body = (
        <>
          <Text style={{ color: "#6B7280", marginBottom: 12 }}>
            If {identifier.trim()} has an account, a code was sent to it.
          </Text>
          {field("Reset code", code, setCode, { keyboardType: "number-pad", autoComplete: "one-time-code" })}
          {field("New password (12+ characters)", password, setPassword, {
            secureTextEntry: true,
            autoComplete: "new-password",
          })}
          {button(
            "Change password",
            () =>
              run(async () => {
                await post("/api/v1/auth/public/reset-password/confirm", {
                  email: identifier.trim(),
                  otp: code.trim(),
                  new_password: password,
                });
                restart();
                setNotice("Password changed. Sign in with your new password.");
              }),
            !code.trim() || password.length < 12,
          )}
        </>
      );
      break;
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 24 }} keyboardShouldPersistTaps="handled">
        <Text style={{ fontSize: 13, color: "#6B7280", textAlign: "center" }}>{brand}</Text>
        <Text style={{ fontSize: 22, fontWeight: "700", color: "#111827", textAlign: "center", marginBottom: 20 }}>
          {title}
        </Text>
        {notice && <Text style={{ color: "#047857", marginBottom: 12, textAlign: "center" }}>{notice}</Text>}
        {body}
        {error && <Text style={{ color: "#B91C1C", marginTop: 12, textAlign: "center" }}>{error}</Text>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
