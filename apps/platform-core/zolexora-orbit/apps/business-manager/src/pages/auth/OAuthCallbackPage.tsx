import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Loader2 } from "lucide-react";
import { completeOAuthSignIn } from "@zolexora/auth-client";
import { saveAuthSession, type BusinessSession } from "@zolexora/auth-client/business-session";
import { useAuthStore } from "../../store/auth.store.js";

const AUTH_URL = import.meta.env.VITE_AUTH_SERVICE_URL ?? "http://localhost:3081";

export function OAuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { setSession } = useAuthStore();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const oauthErr = searchParams.get("error");

    if (oauthErr) {
      setError(oauthErr);
      return;
    }
    if (!code) {
      setError("Missing authorization code. Please sign in again.");
      return;
    }

    (async () => {
      try {
        const res = await completeOAuthSignIn<BusinessSession>({
          authUrl: AUTH_URL,
          code,
          state,
          redirectUri: `${window.location.origin}/auth/callback`,
        });
        saveAuthSession(res);
        setSession(res);
        navigate("/dashboard", { replace: true });
      } catch (err: any) {
        setError(err?.message ?? "Sign-in callback failed.");
      }
    })();
  }, [searchParams, setSession, navigate]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-8 text-center space-y-4">
        {!error ? (
          <>
            <Loader2 className="w-8 h-8 animate-spin text-indigo-600 mx-auto" />
            <h1 className="text-lg font-semibold text-slate-900">Completing sign-in…</h1>
            <p className="text-sm text-slate-500">
              Connecting your Zolexora Account to Orbit Business Manager.
            </p>
          </>
        ) : (
          <>
            <h1 className="text-lg font-semibold text-red-600">Sign-in could not be completed</h1>
            <p className="text-sm text-slate-600">{error}</p>
            <div className="pt-2 flex justify-center gap-3">
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
              >
                Try again
              </Link>
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <ArrowLeft className="w-4 h-4" /> Home
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
