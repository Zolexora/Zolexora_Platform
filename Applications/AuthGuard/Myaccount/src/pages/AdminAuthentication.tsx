import { FormEvent, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Eye, EyeOff, Loader2, Shield } from 'lucide-react';
import { TurnstileWidget, type TurnstileWidgetRef } from '@zolexora/auth-client/turnstile';
import { ApiError, apiRequest } from '../lib/api';
import { getTurnstileSiteKey } from '../lib/env';
import { ThemeToggle } from '../components/ThemeToggle';
import { useTheme } from '../components/ThemeContext';

const ADMINCORE_PRODUCT = 'zolexora-admincore';

function parseAdminCallback(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    const localHttp =
      parsed.protocol === 'http:' &&
      (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost'));
    if (
      (!localHttp && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/auth/callback' ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function AdminAuthentication() {
  const [searchParams] = useSearchParams();
  const product = searchParams.get('product') || '';
  const redirectUri = searchParams.get('redirect_uri') || '';
  const codeChallenge = searchParams.get('code_challenge') || '';
  const codeChallengeMethod = searchParams.get('code_challenge_method') || '';
  const state = searchParams.get('state') || '';
  const siteKey = getTurnstileSiteKey();
  const { theme } = useTheme();
  const turnstileRef = useRef<TurnstileWidgetRef | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [callbackStatus, setCallbackStatus] = useState<'checking' | 'valid' | 'invalid' | 'unavailable'>('checking');
  const parsedCallback = parseAdminCallback(redirectUri);
  const validCallback = parsedCallback !== null;
  const parametersValid = product === ADMINCORE_PRODUCT && validCallback &&
    /^[A-Za-z0-9_-]{16,128}$/.test(state) &&
    /^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge) && codeChallengeMethod === 'S256';
  const requestValid = parametersValid && callbackStatus === 'valid';

  useEffect(() => {
    if (!parametersValid) {
      setCallbackStatus('invalid');
      return;
    }
    let active = true;
    setCallbackStatus('checking');
    void apiRequest<{ success: boolean }>('/api/v1/auth/admin/oauth/validate', {
      method: 'POST',
      auth: false,
      body: { product, redirect_uri: redirectUri },
    }).then((result) => {
      if (active) setCallbackStatus(result.success ? 'valid' : 'invalid');
    }).catch((cause: unknown) => {
      if (active) setCallbackStatus(cause instanceof ApiError && cause.status === 400 ? 'invalid' : 'unavailable');
    });
    return () => { active = false; };
  }, [parametersValid, product, redirectUri]);
  const backTarget = requestValid && parsedCallback ? `${parsedCallback.origin}/` : '/';

  const resetSecurityCheck = () => {
    setTurnstileToken('');
    turnstileRef.current?.reset();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!requestValid) return setError('This Admincore sign-in request is invalid. Start again from Admincore.');
    if (!siteKey) return setError('Admin sign-in is unavailable because MyAccount Turnstile is not configured.');
    if (!turnstileToken) return setError('Complete the security verification check.');
    setBusy(true);
    try {
      const login = await apiRequest<{
        success: boolean;
        customToken: string;
        admin: { is_platform_admin: boolean };
      }>('/api/v1/auth/admin/login', {
        method: 'POST',
        auth: false,
        body: {
          email: email.trim(),
          password,
          turnstile_token: turnstileToken,
        },
      });
      if (!login.success || !login.customToken || login.admin?.is_platform_admin !== true) {
        throw new Error('AuthGuard did not confirm an active platform administrator.');
      }

      const authorization = await apiRequest<{ code: string }>('/api/v1/auth/admin/oauth/authorize', {
        method: 'POST',
        auth: false,
        bearerToken: login.customToken,
        body: {
          product,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
        },
      });
      if (!authorization.code) throw new Error('AuthGuard did not return an Admincore authorization code.');

      const destination = new URL(redirectUri);
      destination.searchParams.set('code', authorization.code);
      destination.searchParams.set('state', state);
      setPassword('');
      resetSecurityCheck();
      window.location.assign(destination.toString());
    } catch (cause: any) {
      setError(cause?.message || 'Admin sign-in failed.');
      setPassword('');
      resetSecurityCheck();
    } finally {
      setBusy(false);
    }
  };

  const input = 'w-full rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] px-3.5 py-2.5 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]';

  return (
    <div className="min-h-screen flex flex-col bg-[var(--page-bg)] text-[var(--ink)]">
      <header className="h-[4.5rem] flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface-solid)] px-4 sm:px-8">
        <a href={backTarget} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-[var(--muted)] hover:bg-[var(--surface-soft)]">
          <ArrowLeft className="h-4 w-4" />
          Back to Admincore
        </a>
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-xs font-bold text-[var(--accent-ink)]">Z</div>
          <span className="text-sm font-semibold text-[var(--ink)]">Zolexora Identity</span>
        </div>
        <ThemeToggle />
      </header>

      <main className="flex flex-1 items-center justify-center p-4 sm:p-8">
        <form onSubmit={submit} className="w-full max-w-md space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--surface-solid)] p-7 shadow-xl shadow-black/5 sm:p-9">
          <div className="text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent)] text-[var(--accent-ink)]">
              <Shield className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-xl font-semibold text-[var(--ink)]">Admincore administrator authentication</h1>
            <p className="mt-2 text-sm text-[var(--muted)]">Use your isolated Zolexora platform administrator credentials.</p>
          </div>

          {!parametersValid && <p role="alert" className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">This Admincore sign-in request is invalid. Start again from Admincore.</p>}
          {parametersValid && callbackStatus === 'checking' && <p role="status" className="rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] p-3 text-sm text-[var(--muted)]">Verifying the Admincore callback…</p>}
          {parametersValid && callbackStatus === 'invalid' && <p role="alert" className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">This Admincore callback is not allowed. Start again from Admincore.</p>}
          {parametersValid && callbackStatus === 'unavailable' && <p role="alert" className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">The Admincore callback could not be verified. Check the AuthService connection and reload this page.</p>}
          {!siteKey && <p role="alert" className="rounded-xl border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-sm text-[var(--warning)]">MyAccount Turnstile is not configured. Contact the platform administrator.</p>}

          <label className="block text-sm font-medium text-[var(--ink)]">
            Email
            <input className={`${input} mt-1.5`} type="email" autoComplete="email" autoFocus required value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
          <div className="block text-sm font-medium text-[var(--ink)]">
            <label htmlFor="admin-password">Password</label>
            <div className="relative mt-1.5">
              <input
                id="admin-password"
                className={`${input} pr-11`}
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((visible) => !visible)}
                className="absolute inset-y-0 right-0 z-10 inline-flex w-11 items-center justify-center rounded-r-xl text-[var(--muted)] hover:bg-[var(--surface-soft)] hover:text-[var(--ink)] cursor-pointer"
              >
                {showPassword ? <EyeOff className="h-5 w-5" strokeWidth={2} /> : <Eye className="h-5 w-5" strokeWidth={2} />}
              </button>
            </div>
          </div>
          {siteKey && <div className="flex justify-center"><TurnstileWidget ref={turnstileRef} siteKey={siteKey} action="track3-admin-authentication" theme={theme} onVerify={setTurnstileToken} onExpire={() => setTurnstileToken('')} /></div>}
          {error && <p role="alert" className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">{error}</p>}
          <button type="submit" disabled={busy || !requestValid || !siteKey || !turnstileToken} className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-[var(--accent-ink)] hover:opacity-90 disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? 'Signing in…' : 'Sign in to Admincore'}
          </button>
          <p className="text-center text-xs leading-relaxed text-[var(--muted)]">This sign-in is reserved for authorized platform administrators. Public account access does not grant Admincore access.</p>
        </form>
      </main>
    </div>
  );
}
