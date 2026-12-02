"use client";
import { useAuthStore } from "@/store";
import { useAuth } from "@zolexora/auth-client/react";
import { getMyAccountUrl } from "@zolexora/auth-client";
import { setActiveOrganizationId } from "@zolexora/shop-sign-in";
import { runtimeConfig } from "@/lib/runtime";
import { User, Shield, ExternalLink } from "lucide-react";
import toast from "react-hot-toast";
import { useRouter } from "next/navigation";

export default function SettingsPage() {
  const { user, logout } = useAuthStore();
  const router = useRouter();
  const { signOut } = useAuth();
  const myAccountUrl = getMyAccountUrl(runtimeConfig().myAccountUrl);

  const handleLogout = async () => {
    await signOut();
    setActiveOrganizationId(null);
    logout();
    router.push("/auth");
    toast.success("Signed out");
  };

  if (!user) return null;

  return (
    <div className="max-w-xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-ink">Settings</h1>
        <p className="text-ink-muted text-sm mt-0.5">Seller account &amp; organization overview</p>
      </div>

      {/* Central Zolexora Account card */}
      <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-5">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-2xl bg-gold flex items-center justify-center text-2xl font-black text-ink">
            {user.name?.[0]?.toUpperCase()}
          </div>
          <div>
            <p className="font-bold text-ink">{user.name}</p>
            <p className="text-sm text-ink-muted">{user.email}</p>
          </div>
        </div>

        <div className="pt-3 border-t border-gray-100 space-y-3">
          <p className="text-xs text-ink-muted">
            Profile details, custom @zolexora.com handle, KYB/KYC verification, scoped team members, and password/MFA security are managed centrally on myaccount.zolexora.com.
          </p>
          <a
            href={`${myAccountUrl}/profile`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-10 px-5 bg-gold hover:bg-gold-dark rounded-xl items-center gap-2 font-bold text-sm text-ink transition-all"
          >
            Manage on myaccount.zolexora.com
            <ExternalLink size={14} />
          </a>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4">
        {[
          { icon: Shield, label: "Account Status", value: user.is_active ? "Active" : "Suspended", color: user.is_active ? "text-green-700 bg-green-50" : "text-red-600 bg-red-50" },
          { icon: User, label: "Email Verified", value: user.is_email_verified ? "Yes" : "No", color: user.is_email_verified ? "text-green-700 bg-green-50" : "text-amber-700 bg-amber-50" },
        ].map(({ icon: Icon, label, value, color }) => (
          <div key={label} className="bg-white rounded-2xl border border-gray-100 p-4">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center mb-2 ${color.split(" ")[1]}`}>
              <Icon size={15} className={color.split(" ")[0]} />
            </div>
            <p className="text-sm font-bold text-ink">{value}</p>
            <p className="text-[11px] text-ink-muted mt-0.5">{label}</p>
          </div>
        ))}
      </div>

      {/* Session */}
      <div className="bg-white rounded-2xl border border-gray-100 p-5">
        <h3 className="font-bold text-sm text-ink mb-4">Account Session</h3>
        <button onClick={handleLogout}
          className="h-10 px-5 border border-red-200 text-red-600 rounded-xl text-sm font-semibold hover:bg-red-50 transition-colors">
          Sign Out
        </button>
      </div>
    </div>
  );
}
