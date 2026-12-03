import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ExternalLink, Loader2, ShieldCheck } from "lucide-react";
import { getMyAccountUrl, startOAuthSignIn } from "@zolexora/auth-client";

const PRODUCT = import.meta.env.VITE_ORBIT_PRODUCT_ID ?? "orbit";

export function LoginPage() {
  const [loadingMode, setLoadingMode] = useState<"login" | "signup" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const myAccountUrl = getMyAccountUrl(import.meta.env.VITE_MYACCOUNT_PUBLIC_URL);

  const handleContinue = async (mode: "login" | "signup") => {
    setError(null);
    setLoadingMode(mode);
    try {
      await startOAuthSignIn({
        product: PRODUCT,
        myAccountUrl,
        redirectUri: `${window.location.origin}/auth/callback`,
        mode,
      });
    } catch (err: any) {
      setError(err?.message ?? "Unable to open Zolexora Account sign-in.");
      setLoadingMode(null);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-8">
        <div className="mb-5">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back
          </Link>
        </div>

        <div className="flex items-center gap-3 mb-7">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white font-bold text-lg">
            O
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Zolexora Orbit</h1>
            <p className="text-xs text-slate-500">Business Manager Sign In</p>
          </div>
        </div>

        {error && (
          <div className="mb-5 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 mb-6 text-xs text-slate-600 flex items-start gap-3">
          <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
          <p>
            Sign in centrally with your Zolexora Account (Organization or scoped Orbit Member) via{" "}
            <span className="font-medium text-slate-900">myaccount.zolexora.com</span>.
          </p>
        </div>

        <div className="space-y-3">
          <button
            type="button"
            disabled={loadingMode !== null}
            onClick={() => handleContinue("login")}
            className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            {loadingMode === "login" && <Loader2 className="w-4 h-4 animate-spin" />}
            Continue with Zolexora Account
          </button>

          <button
            type="button"
            disabled={loadingMode !== null}
            onClick={() => handleContinue("signup")}
            className="w-full py-2.5 px-4 border border-slate-300 hover:bg-slate-50 disabled:opacity-60 text-slate-800 font-medium text-sm rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            {loadingMode === "signup" && <Loader2 className="w-4 h-4 animate-spin" />}
            Create Business Account
          </button>
        </div>

        <div className="mt-6 pt-5 border-t border-slate-100 text-center">
          <a
            href={`${myAccountUrl}/profile`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-indigo-600 transition-colors"
          >
            Manage account &amp; verification on myaccount.zolexora.com
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </div>
    </div>
  );
}
