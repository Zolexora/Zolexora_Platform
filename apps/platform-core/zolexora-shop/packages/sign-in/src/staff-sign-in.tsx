import React from "react";
import { PublicSignIn } from "./public-sign-in";

export interface StaffSignInProps {
  turnstileSiteKey?: string;
  myAccountUrl?: string;
  brand?: string;
  accent?: string;
  onSignedIn?: () => void;
}

/**
 * Legacy export kept compatible for v2: Track 2 standalone staff sign-in is removed.
 * Scoped Marketplace members sign in centrally via Zolexora Account (myaccount.zolexora.com).
 */
export function StaffSignIn({ myAccountUrl, brand = "Zolexora", accent = "#111827", onSignedIn }: StaffSignInProps) {
  return <PublicSignIn myAccountUrl={myAccountUrl} brand={brand} accent={accent} onSignedIn={onSignedIn} />;
}
