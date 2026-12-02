"use client";
import { useRouter } from "next/navigation";
import { OAuthCallback } from "@zolexora/shop-sign-in";

export default function AuthCallbackPage() {
  const router = useRouter();
  return (
    <div className="px-4 py-10">
      <OAuthCallback
        brand="Zolexora Shop"
        accent="#1C1C1C"
        authPath="/auth"
        homePath="/"
        onSignedIn={() => router.replace("/")}
      />
    </div>
  );
}
