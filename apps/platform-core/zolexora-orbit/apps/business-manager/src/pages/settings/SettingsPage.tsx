import { ExternalLink } from "lucide-react";
import { getMyAccountUrl } from "@zolexora/auth-client";

export function SettingsPage() {
  const myAccountUrl = getMyAccountUrl(import.meta.env.VITE_MYACCOUNT_PUBLIC_URL);

  return (
    <div className="max-w-3xl space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Settings</h1>

      <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-3">
        <h2 className="text-base font-semibold text-slate-900">
          Zolexora Account &amp; Verification
        </h2>
        <p className="text-sm text-slate-600">
          Organization identity, team members, KYC/KYB verification, and security settings are managed centrally in Zolexora Account.
        </p>
        <a
          href={`${myAccountUrl}/profile`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 transition-colors"
        >
          Open myaccount.zolexora.com
          <ExternalLink className="w-4 h-4" />
        </a>
      </div>
    </div>
  );
}
