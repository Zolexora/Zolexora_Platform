"use client";
import { useRouter } from "next/navigation";
import { OAuthCallback, setActiveOrganizationId } from "@zolexora/shop-sign-in";

export default function SellerAuthCallbackPage() {
  const router = useRouter();
  return (
    <div className="min-h-screen bg-surface px-4 py-10">
      <OAuthCallback
        brand="Zolexora Seller"
        accent="#C9A84C"
        authPath="/auth"
        homePath="/"
        onSignedIn={() => {
          setActiveOrganizationId(null);
          router.replace("/organisations");
        }}
      />
    </div>
  );
}
