"use client";
import { useRouter } from "next/navigation";
import { PublicSignIn } from "@zolexora/shop-sign-in";
import { firebaseAuth } from "@/lib/firebase";
import { runtimeConfig } from "@/lib/runtime";

/** Unified v2 Zolexora Account sign-in (myaccount.zolexora.com) for Seller owners & scoped members. */
export default function AuthPage() {
  const router = useRouter();
  const config = runtimeConfig();

  return (
    <div className="min-h-screen bg-surface px-4 py-10">
      <PublicSignIn
        authUrl={config.authServiceUrl}
        myAccountUrl={config.myAccountUrl}
        turnstileSiteKey={config.turnstileSiteKey}
        firebaseAuth={firebaseAuth}
        brand="Zolexora Seller"
        accent="#C9A84C"
        backHref="/"
        onSignedIn={() => router.push("/organisations")}
      />
    </div>
  );
}
