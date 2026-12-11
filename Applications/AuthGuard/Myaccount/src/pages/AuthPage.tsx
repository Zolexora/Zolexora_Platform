import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowLeft, Building2, CheckCircle2, Eye, EyeOff, Home, Loader2, Shield, User, XCircle } from 'lucide-react';
import { TurnstileWidget, type TurnstileWidgetRef } from '@zolexora/auth-client/turnstile';
import {
  apiRequest,
  clearSession,
  readSession,
  writeSession,
  ApiError,
} from '../lib/api';
import { getTurnstileSiteKey } from '../lib/env';
import { isFirebaseReady, sendPhoneSmsCode, signInGoogleIdToken } from '../lib/firebase';
import { safeReturnTo } from '../lib/returnTo';
import { ThemeToggle } from '../components/ThemeToggle';
import { useTheme } from '../components/ThemeContext';

type Step =
  | 'identifier'
  | 'password'
  | 'mfa'
  | 'verify_email'
  | 'verify_phone'
  | 'account_setup'
  | 'forgot_request'
  | 'forgot_confirm';

export function AuthPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { theme } = useTheme();

  // OAuth2 PKCE parameters (passed by FleetCores, Marketplace, IMS, etc.)
  const redirectUri = searchParams.get('redirect_uri') || '';
  const codeChallenge = searchParams.get('code_challenge') || '';
  const codeChallengeMethod = searchParams.get('code_challenge_method') || 'S256';
  const product = searchParams.get('product') || 'myaccount';
  const state = searchParams.get('state') || '';
  const returnTo = searchParams.get('return_to') || '';
  const promptParam = searchParams.get('prompt') || '';

  const isOAuthFlow = Boolean(redirectUri && codeChallenge);
  const existingSession = readSession();

  const [step, setStep] = useState<Step>('identifier');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useExistingSwitch, setUseExistingSwitch] = useState(promptParam === 'login');
  const [authMethod, setAuthMethod] = useState<'password' | 'google'>('password');

  // Config & Turnstile
  const siteKey = getTurnstileSiteKey();
  const turnstileRef = useRef<TurnstileWidgetRef | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [mobileVerificationRequired, setMobileVerificationRequired] = useState(true);
  const turnstileAction =
    step === 'forgot_request'
      ? 'track1-public-reset-password'
      : step === 'identifier' || authMethod === 'google'
        ? 'track1-public-continue'
        : 'track1-public-login';

  useEffect(() => {
    setTurnstileToken('');
    turnstileRef.current?.reset();
  }, [turnstileAction]);

  // Flow fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaTicket, setMfaTicket] = useState('');

  // Signup state
  const [signupToken, setSignupToken] = useState('');
  const [email, setEmail] = useState('');
  const [emailOtp, setEmailOtp] = useState('');
  const [phone, setPhone] = useState('');
  const [smsOtp, setSmsOtp] = useState('');
  const [smsConfirmResult, setSmsConfirmResult] = useState<any>(null);
  const [accountType, setAccountType] = useState<'user' | 'organisation'>('user');
  const [zolexoraHandle, setZolexoraHandle] = useState('');
  const [handleCheck, setHandleCheck] = useState<{
    checking: boolean;
    available?: boolean;
    zolexora_id?: string;
    reason?: string;
  }>({ checking: false });
  const [displayName, setDisplayName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  // Reset password state
  const [resetEmail, setResetEmail] = useState('');
  const [resetOtp, setResetOtp] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);

  useEffect(() => {
    apiRequest<{ mobile_verification_required: boolean }>('/api/v1/auth/public/config', { auth: false })
      .then((c) => setMobileVerificationRequired(Boolean(c.mobile_verification_required)))
      .catch(() => {});
  }, []);

  // Debounced live Zolexora ID availability check
  useEffect(() => {
    const clean = zolexoraHandle.trim();
    if (step !== 'account_setup' || clean.length < 3) {
      setHandleCheck({ checking: false });
      return;
    }
    setHandleCheck({ checking: true });
    const t = setTimeout(async () => {
      try {
        const res = await apiRequest<{ available: boolean; zolexora_id?: string; reason?: string }>(
          `/api/v1/auth/handle-available?handle=${encodeURIComponent(clean)}`,
          { auth: false },
        );
        setHandleCheck({ checking: false, ...res });
      } catch {
        setHandleCheck({ checking: false });
      }
    }, 300);
    return () => clearTimeout(t);
  }, [zolexoraHandle, step]);

  const backTarget = useMemo(() => {
    if (returnTo) return safeReturnTo(returnTo, window.location.origin) || '/';
    if (redirectUri) {
      const safe = safeReturnTo(redirectUri, window.location.origin);
      if (safe && !safe.startsWith('/')) {
        try {
          return new URL(safe).origin;
        } catch {
          return '/';
        }
      }
    }
    return '/';
  }, [redirectUri, returnTo]);

  const finishWithSession = async (loginResponse: any) => {
    writeSession(loginResponse);
    if (isOAuthFlow) {
      const codeRes = await apiRequest<{ code: string }>('/api/v1/oauth/authorize', {
        method: 'POST',
        body: {
          product,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
        },
      });
      const dest = new URL(redirectUri);
      dest.searchParams.set('code', codeRes.code);
      if (state) dest.searchParams.set('state', state);
      window.location.assign(dest.toString());
      return;
    }
    toast.success('Signed in to Zolexora');
    navigate('/');
  };

  const resetTurnstile = () => {
    setTurnstileToken('');
    turnstileRef.current?.reset();
  };

  const handleContinueExisting = async () => {
    if (!existingSession) return;
    setError(null);
    setBusy(true);
    try {
      const codeRes = await apiRequest<{ code: string }>('/api/v1/oauth/authorize', {
        method: 'POST',
        body: {
          product,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
        },
      });
      const dest = new URL(redirectUri);
      dest.searchParams.set('code', codeRes.code);
      if (state) dest.searchParams.set('state', state);
      window.location.assign(dest.toString());
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 401) {
        clearSession();
        setUseExistingSwitch(true);
        setError('Your previous session expired. Sign in again.');
      } else {
        setError(e?.message || 'Unable to authorize application.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    setError(null);
    if (authMethod !== 'google') {
      setAuthMethod('google');
      resetTurnstile();
      setError('Complete the security check, then choose Google again.');
      return;
    }
    if (siteKey && !turnstileToken) return setError('Complete the security verification check first.');
    setBusy(true);
    try {
      const id_token = await signInGoogleIdToken();
      const res = await apiRequest<any>('/api/v1/auth/google', {
        method: 'POST',
        auth: false,
        body: { id_token, product, turnstile_token: turnstileToken },
      });
      if (res.mfa_required) {
        setMfaTicket(res.mfa_ticket);
        setStep('mfa');
      } else if (res.next === 'done') {
        await finishWithSession(res);
      } else {
        setSignupToken(res.signup_token || '');
        if (res.email) setEmail(res.email);
        if (res.suggested_name) setDisplayName(res.suggested_name);
        setStep((res.next as Step) || 'verify_phone');
      }
    } catch (e: any) {
      setError(e?.message || 'Google sign-in failed.');
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  };

  const handleIdentify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const idVal = identifier.trim();
    if (!idVal) return setError('Enter your email, mobile number, or Zolexora ID.');
    if (siteKey && !turnstileToken) return setError('Complete the security verification check.');
    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/identify', {
        method: 'POST',
        auth: false,
        body: {
          identifier: idVal,
          product,
          turnstile_token: turnstileToken,
        },
      });

      setIdentifier(idVal);
      setSignupToken(res.signup_token || '');
      setAuthMethod('password');
      if (res.exists) {
        setPassword('');
        setStep('password');
      } else if (res.next === 'verify_email') {
        setEmail(idVal.trim().toLowerCase());
        setStep('verify_email');
      } else {
        setPhone(idVal.trim());
        setStep('verify_phone');
      }
    } catch (e: any) {
      setError(e?.message || 'Could not find or start your account.');
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (authMethod !== 'password') {
      setAuthMethod('password');
      resetTurnstile();
      setError('Complete the security check, then sign in with your password.');
      return;
    }
    const idVal = identifier.trim();
    if (!idVal) return setError('Enter your email, mobile number, or Zolexora ID.');
    if (!password) return setError('Enter your password.');
    if (siteKey && !turnstileToken) return setError('Complete the security verification check.');
    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/login', {
        method: 'POST',
        auth: false,
        body: {
          identifier: idVal,
          password,
          product,
          turnstile_token: turnstileToken,
        },
      });
      if (res.mfa_required) {
        setMfaTicket(res.mfa_ticket);
        setStep('mfa');
        return;
      }
      await finishWithSession(res);
    } catch (e: any) {
      setError(e?.message || 'Invalid credentials.');
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/mfa/verify', {
        method: 'POST',
        auth: false,
        body: { mfa_ticket: mfaTicket, code: mfaCode.trim() },
      });
      await finishWithSession(res);
    } catch (e: any) {
      setError(e?.message || 'Invalid authenticator code.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendEmailCode = async () => {
    setError(null);
    if (!email.trim()) return setError('Enter a valid email address.');
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/public/signup/email/send', {
        method: 'POST',
        auth: false,
        body: { signup_token: signupToken || undefined, email: email.trim() },
      });
      toast.success(`Verification code sent to ${email.trim()}`);
    } catch (e: any) {
      setError(e?.message || 'Unable to send email code.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/public/signup/email/verify', {
        method: 'POST',
        auth: false,
        body: { email: email.trim(), otp: emailOtp.trim(), signup_token: signupToken || undefined },
      });
      setSignupToken(res.signup_token);
      setStep(res.next as Step);
    } catch (e: any) {
      setError(e?.message || 'Invalid verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendPhoneSms = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!phone.trim()) return setError('Enter mobile number in E.164 format (e.g. +919876543210).');
    setBusy(true);
    try {
      if (!mobileVerificationRequired) {
        const res = await apiRequest<any>('/api/v1/auth/public/signup/phone', {
          method: 'POST',
          auth: false,
          body: { phone_number: phone.trim(), signup_token: signupToken || undefined },
        });
        setSignupToken(res.signup_token);
        setStep(res.next as Step);
        return;
      }
      const confirmation = await sendPhoneSmsCode(phone.trim(), 'recaptcha-container');
      setSmsConfirmResult(confirmation);
      toast.success(`SMS code sent to ${phone.trim()}`);
    } catch (e: any) {
      setError(e?.message || 'Could not send mobile verification.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPhoneSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsConfirmResult) return;
    setError(null);
    setBusy(true);
    try {
      const cred = await smsConfirmResult.confirm(smsOtp.trim());
      const firebase_id_token = await cred.user.getIdToken();
      const res = await apiRequest<any>('/api/v1/auth/public/signup/phone', {
        method: 'POST',
        auth: false,
        body: { firebase_id_token, signup_token: signupToken || undefined },
      });
      setSignupToken(res.signup_token);
      setPhone(res.phone_number || phone);
      setStep(res.next as Step);
    } catch (e: any) {
      setError(e?.message || 'Invalid SMS verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!zolexoraHandle.trim()) return setError('Choose your custom Zolexora ID.');
    if (handleCheck.available === false) return setError(handleCheck.reason || 'Choose another Zolexora ID.');
    if (accountType === 'organisation' && !legalName.trim()) return setError('Enter your business legal name.');
    if (accountType === 'user' && !displayName.trim()) return setError('Enter your full name.');
    if (newPassword.length < 12) return setError('Password must be at least 12 characters.');

    setBusy(true);
    try {
      const res = await apiRequest<any>('/api/v1/auth/signup/complete', {
        method: 'POST',
        auth: false,
        body: {
          signup_token: signupToken,
          account_type: accountType,
          zolexora_id: zolexoraHandle.trim(),
          display_name: accountType === 'user' ? displayName.trim() : tradeName.trim() || legalName.trim(),
          legal_name: accountType === 'organisation' ? legalName.trim() : undefined,
          trade_name: accountType === 'organisation' && tradeName.trim() ? tradeName.trim() : undefined,
          password: newPassword,
          product,
        },
      });
      await finishWithSession(res);
    } catch (e: any) {
      setError(e?.message || 'Could not create account.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/public/reset-password', {
        method: 'POST',
        auth: false,
        body: { email: resetEmail.trim(), turnstile_token: turnstileToken },
      });
      toast.success('If that account exists, a reset code was emailed.');
      setStep('forgot_confirm');
    } catch (e: any) {
      setError(e?.message || 'Could not send reset code.');
      resetTurnstile();
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/public/reset-password/confirm', {
        method: 'POST',
        auth: false,
        body: { email: resetEmail.trim(), otp: resetOtp.trim(), new_password: resetPassword },
      });
      toast.success('Password updated. Sign in with your new password.');
      setIdentifier(resetEmail.trim());
      setPassword('');
      setAuthMethod('password');
      setStep('password');
    } catch (e: any) {
      setError(e?.message || 'Reset failed.');
    } finally {
      setBusy(false);
    }
  };

  const openPasswordReset = () => {
    const candidate = existingSession?.account.email || identifier.trim();
    setResetEmail(candidate.includes('@') && !candidate.endsWith('@zolexora.com') ? candidate : '');
    setUseExistingSwitch(true);
    setStep('forgot_request');
  };

  const returnToIdentifier = () => {
    setError(null);
    setPassword('');
    setAuthMethod('password');
    setStep('identifier');
  };

  return (
    <div className="auth-page min-h-screen flex flex-col">
      {/* Top navigation bar with Back / Home button */}
      <header className="auth-topbar px-4 sm:px-8 h-[4.5rem] flex items-center justify-between border-b">
        <a
          href={backTarget}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-lg hover:bg-slate-100"
        >
          {isOAuthFlow || returnTo ? <ArrowLeft className="h-4 w-4" /> : <Home className="h-4 w-4" />}
          {isOAuthFlow || returnTo ? 'Back to app' : 'Home'}
        </a>
        <div className="flex items-center gap-2">
          <div className="brand-mark h-8 w-8 rounded-lg font-bold text-xs">
            Z
          </div>
          <span className="text-sm font-semibold text-slate-900">Zolexora Identity</span>
        </div>
        <ThemeToggle />
      </header>

      <div className="auth-stage flex-1 p-4 sm:p-6 lg:p-8">
        <aside className="auth-hero hidden lg:flex flex-col justify-between gap-8">
          <div className="relative z-[1] space-y-6">
            <div>
              <div className="auth-hero-eyebrow">Zolexora identity layer</div>
              <h2>One identity for every workspace.</h2>
              <p>
                Move between personal and business products with one secure account, one profile, and a clear view of every active session.
              </p>
              <div className="auth-hero-pills">
                <span className="auth-hero-pill">Single sign-on</span>
                <span className="auth-hero-pill">Built for teams</span>
                <span className="auth-hero-pill">Security first</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5 pt-2">
              <div className="rounded-2xl border border-sky-200/15 bg-white/5 p-4 backdrop-blur-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-sky-300">Unified SSO</div>
                <div className="mt-1 text-sm text-sky-50/90">Sign in once to access FleetCores, operations, and partner portals.</div>
              </div>
              <div className="rounded-2xl border border-sky-200/15 bg-white/5 p-4 backdrop-blur-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-sky-300">Role &amp; Team Access</div>
                <div className="mt-1 text-sm text-sky-50/90">Centralised roles, scoped employee logins, and granular permission controls.</div>
              </div>
              <div className="rounded-2xl border border-sky-200/15 bg-white/5 p-4 backdrop-blur-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-sky-300">KYC &amp; Payouts</div>
                <div className="mt-1 text-sm text-sky-50/90">Manage PAN, GSTIN compliance, and verified settlement accounts.</div>
              </div>
              <div className="rounded-2xl border border-sky-200/15 bg-white/5 p-4 backdrop-blur-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-sky-300">2FA &amp; Sessions</div>
                <div className="mt-1 text-sm text-sky-50/90">Protect your account with TOTP authenticator apps and device monitoring.</div>
              </div>
            </div>
          </div>
          <div className="relative z-[1] flex items-center justify-between gap-3 pt-4 border-t border-sky-200/15 text-sm text-sky-100/80">
            <span className="inline-flex items-center gap-2.5">
              <Shield className="h-5 w-5 text-cyan-300" />
              <span>Protected by Zolexora AuthGuard</span>
            </span>
            <span className="text-xs text-sky-200/70 font-mono">PKCE · TLS · Audit Logged</span>
          </div>
        </aside>

        <div className="auth-card flex flex-col justify-center space-y-6">
          <div className="text-center space-y-1.5">
            <div className="brand-mark mx-auto h-12 w-12 rounded-2xl font-bold text-lg">
              Z
            </div>
            <h1 className="text-xl font-semibold text-slate-900">
              {step === 'account_setup'
                ? 'Choose your Zolexora Account'
                : step === 'verify_email'
                  ? 'Verify your email'
                  : step === 'verify_phone'
                    ? 'Add your mobile number'
                    : step === 'password'
                      ? 'Enter your password'
                      : step === 'identifier'
                        ? isOAuthFlow
                          ? `Sign in to continue to ${product.toUpperCase()}`
                          : 'Sign in or create your account'
                    : isOAuthFlow
                      ? `Sign in to continue to ${product.toUpperCase()}`
                      : 'Sign in with Zolexora'}
            </h1>
            <p className="text-sm text-slate-500">
              One central Zolexora account across personal and business workspaces
            </p>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          {/* Fast SSO account chooser if user is already signed into myaccount */}
          {isOAuthFlow && existingSession && !useExistingSwitch && step === 'identifier' ? (
            <div className="space-y-3">
              <button
                type="button"
                disabled={busy}
                onClick={handleContinueExisting}
                className="w-full p-4 rounded-xl border border-slate-200 hover:border-[#0B1F3A] hover:bg-slate-50 text-left flex items-center justify-between transition-colors cursor-pointer"
              >
                <div>
                  <div className="font-medium text-slate-900">
                    Continue as {existingSession.account.display_name || existingSession.account.zolexora_id}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {existingSession.account.zolexora_id} · {existingSession.account.account_type}
                  </div>
                </div>
                {busy ? <Loader2 className="h-4 w-4 animate-spin text-slate-500" /> : <span className="text-sm font-medium text-[#0B1F3A]">Continue →</span>}
              </button>
              <button
                type="button"
                onClick={() => setUseExistingSwitch(true)}
                className="w-full text-center text-sm text-slate-600 hover:text-slate-900 py-2 cursor-pointer"
              >
                Use another Zolexora account
              </button>
            </div>
          ) : null}

          {/* Turnstile widget when step needs bot check */}
          {['identifier', 'password', 'forgot_request'].includes(step) &&
            siteKey &&
            (!isOAuthFlow || !existingSession || useExistingSwitch) && (
              <div className="flex justify-center">
                <TurnstileWidget
                  key={turnstileAction}
                  ref={turnstileRef}
                  siteKey={siteKey}
                  action={turnstileAction}
                  theme={theme}
                  onVerify={(t) => setTurnstileToken(t)}
                  onExpire={() => setTurnstileToken('')}
                />
              </div>
            )}

          {step === 'identifier' && (!isOAuthFlow || !existingSession || useExistingSwitch) && (
            <div className="space-y-4">
              {isFirebaseReady() && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleGoogle}
                    className="w-full h-11 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-medium text-sm text-slate-700 flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    Continue with Google
                  </button>
                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-slate-200" />
                    <span className="mx-3 text-xs uppercase text-slate-400">or</span>
                    <div className="flex-grow border-t border-slate-200" />
                  </div>
                </>
              )}

              <form onSubmit={handleIdentify} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Email, mobile number, or Zolexora ID
                  </label>
                  <input
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="you@example.com or abc@zolexora.com"
                    autoFocus
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-300 focus:border-[#0B1F3A] focus:outline-none text-sm"
                  />
                </div>
                <p className="text-xs text-slate-500">
                  We will find your account or start the secure signup steps.
                </p>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-11 rounded-xl bg-[#0B1F3A] hover:bg-[#143056] text-white font-medium text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Continue
                </button>
              </form>
            </div>
          )}

          {step === 'password' && (!isOAuthFlow || !existingSession || useExistingSwitch) && (
            <div className="space-y-4">
              <button
                type="button"
                onClick={returnToIdentifier}
                className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" />
                Change email or mobile
              </button>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-600">
                {identifier}
              </div>
              <form onSubmit={handlePasswordLogin} className="space-y-4">
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-3">
                    <label className="block text-sm font-medium text-slate-700">Password</label>
                    <button
                      type="button"
                      onClick={openPasswordReset}
                      className="auth-password-reset text-sm font-medium hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      className="w-full h-11 px-3.5 pr-11 rounded-xl border border-slate-300 focus:border-[#0B1F3A] focus:outline-none text-sm"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      title={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword((visible) => !visible)}
                      className="absolute inset-y-0 right-0 z-10 inline-flex w-11 items-center justify-center rounded-r-xl text-slate-600 hover:bg-slate-100 hover:text-[#0B1F3A] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="h-5 w-5" strokeWidth={2} /> : <Eye className="h-5 w-5" strokeWidth={2} />}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-11 rounded-xl bg-[#0B1F3A] hover:bg-[#143056] text-white font-medium text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Sign in
                </button>
              </form>
            </div>
          )}

          {step === 'mfa' && (
            <form onSubmit={handleVerifyMfa} className="space-y-4">
              <div className="flex items-center gap-2 text-sm text-slate-600 bg-slate-100 p-3 rounded-xl">
                <Shield className="h-4 w-4 text-[#0B1F3A] shrink-0" />
                Enter the 6-digit code from your authenticator app.
              </div>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder="000000"
                autoFocus
                className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-center tracking-widest font-mono text-lg"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-xl bg-[#0B1F3A] text-white font-medium text-sm cursor-pointer"
              >
                {busy ? 'Verifying...' : 'Verify'}
              </button>
            </form>
          )}

          {step === 'verify_email' && (
            <form onSubmit={handleVerifyEmailOtp} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Email address</label>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="flex-1 h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                  <button
                    type="button"
                    onClick={handleSendEmailCode}
                    disabled={busy}
                    className="px-3 rounded-xl border border-slate-300 text-xs font-medium hover:bg-slate-50 cursor-pointer"
                  >
                    Send OTP
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">6-digit email code</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={emailOtp}
                  onChange={(e) => setEmailOtp(e.target.value)}
                  placeholder="123456"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-center tracking-widest font-mono text-lg"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-xl bg-[#0B1F3A] text-white font-medium text-sm cursor-pointer"
              >
                {busy ? 'Verifying...' : 'Verify Email'}
              </button>
            </form>
          )}

          {step === 'verify_phone' && (
            <div className="space-y-4">
              <div id="recaptcha-container" />
              {!smsConfirmResult ? (
                <form onSubmit={handleSendPhoneSms} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Mobile number (E.164)</label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+919876543210"
                      className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-11 rounded-xl bg-[#0B1F3A] text-white font-medium text-sm cursor-pointer"
                  >
                    {busy ? 'Processing...' : mobileVerificationRequired ? 'Send SMS code' : 'Continue'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleConfirmPhoneSms} className="space-y-4">
                  <p className="text-sm text-slate-600">Enter the SMS code sent to {phone}.</p>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={smsOtp}
                    onChange={(e) => setSmsOtp(e.target.value)}
                    placeholder="123456"
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-center tracking-widest font-mono text-lg"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-11 rounded-xl bg-[#0B1F3A] text-white font-medium text-sm cursor-pointer"
                  >
                    {busy ? 'Verifying...' : 'Confirm Mobile'}
                  </button>
                </form>
              )}
            </div>
          )}

          {step === 'account_setup' && (
            <form onSubmit={handleCompleteSignup} className="space-y-4">
              {/* Two account type cards: Personal vs Business */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setAccountType('user')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    accountType === 'user'
                      ? 'border-[#0B1F3A] bg-[#0B1F3A]/5 ring-1 ring-[#0B1F3A]'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <User className="h-4 w-4 text-[#0B1F3A] mb-1" />
                  <div className="text-sm font-semibold text-slate-900">Personal Account</div>
                  <div className="text-xs text-slate-500">Individual identity</div>
                </button>
                <button
                  type="button"
                  onClick={() => setAccountType('organisation')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    accountType === 'organisation'
                      ? 'border-[#0B1F3A] bg-[#0B1F3A]/5 ring-1 ring-[#0B1F3A]'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <Building2 className="h-4 w-4 text-[#0B1F3A] mb-1" />
                  <div className="text-sm font-semibold text-slate-900">Business Account</div>
                  <div className="text-xs text-slate-500">Company or fleet</div>
                </button>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Choose your Zolexora ID
                </label>
                <div className="flex items-center rounded-xl border border-slate-300 overflow-hidden focus-within:border-[#0B1F3A]">
                  <input
                    type="text"
                    value={zolexoraHandle}
                    onChange={(e) => setZolexoraHandle(e.target.value.toLowerCase().replace(/@zolexora\.com$/, ''))}
                    placeholder={accountType === 'organisation' ? 'acme.logistics' : 'asha.rao'}
                    className="flex-1 h-11 px-3.5 text-sm focus:outline-none"
                  />
                  <span className="px-3 text-xs font-medium text-slate-500 bg-slate-100 h-11 flex items-center border-l border-slate-200">
                    @zolexora.com
                  </span>
                </div>
                {handleCheck.checking ? (
                  <p className="text-xs text-slate-500 mt-1">Checking availability...</p>
                ) : handleCheck.available === true ? (
                  <p className="text-xs text-emerald-600 mt-1 flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {handleCheck.zolexora_id} is available
                  </p>
                ) : handleCheck.available === false ? (
                  <p className="text-xs text-red-600 mt-1 flex items-center gap-1">
                    <XCircle className="h-3.5 w-3.5" />
                    {handleCheck.reason || 'Unavailable'}
                  </p>
                ) : null}
              </div>

              {accountType === 'user' ? (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">Full name</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Asha Rao"
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Legal business name</label>
                    <input
                      type="text"
                      value={legalName}
                      onChange={(e) => setLegalName(e.target.value)}
                      placeholder="Denebpollux Logistics Pvt Ltd"
                      className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Trade / brand name (optional)</label>
                    <input
                      type="text"
                      value={tradeName}
                      onChange={(e) => setTradeName(e.target.value)}
                      placeholder="Denebpollux"
                      className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Password (12+ characters)</label>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    className="w-full h-11 px-3.5 pr-11 rounded-xl border border-slate-300 text-sm"
                  />
                  <button
                    type="button"
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    title={showNewPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowNewPassword((visible) => !visible)}
                    className="absolute inset-y-0 right-0 z-10 inline-flex w-11 items-center justify-center rounded-r-xl text-slate-600 hover:bg-slate-100 hover:text-[#0B1F3A] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff className="h-5 w-5" strokeWidth={2} /> : <Eye className="h-5 w-5" strokeWidth={2} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-xl bg-[#0B1F3A] hover:bg-[#143056] text-white font-medium text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Create Account & Continue
              </button>
            </form>
          )}

          {step === 'forgot_request' && (
            <form onSubmit={handleRequestReset} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Account email</label>
                <input
                  type="email"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-xl bg-[#0B1F3A] text-white font-medium text-sm cursor-pointer"
              >
                {busy ? 'Sending...' : 'Send reset code'}
              </button>
              <button
                type="button"
                onClick={() => setStep('password')}
                className="w-full text-center text-sm text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Back to password
              </button>
            </form>
          )}

          {step === 'forgot_confirm' && (
            <form onSubmit={handleConfirmReset} className="space-y-4">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={resetOtp}
                onChange={(e) => setResetOtp(e.target.value)}
                placeholder="6-digit code"
                className="w-full h-11 px-3.5 rounded-xl border border-slate-300 text-center font-mono"
              />
              <div className="relative">
                <input
                  type={showResetPassword ? 'text' : 'password'}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="New password (12+ chars)"
                  autoComplete="new-password"
                  className="w-full h-11 px-3.5 pr-11 rounded-xl border border-slate-300 text-sm"
                />
                <button
                  type="button"
                  aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                  title={showResetPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowResetPassword((visible) => !visible)}
                  className="absolute inset-y-0 right-0 z-10 inline-flex w-11 items-center justify-center rounded-r-xl text-slate-600 hover:bg-slate-100 hover:text-[#0B1F3A] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white cursor-pointer"
                >
                  {showResetPassword ? <EyeOff className="h-5 w-5" strokeWidth={2} /> : <Eye className="h-5 w-5" strokeWidth={2} />}
                </button>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-xl bg-[#0B1F3A] text-white font-medium text-sm cursor-pointer"
              >
                {busy ? 'Updating...' : 'Reset password'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
