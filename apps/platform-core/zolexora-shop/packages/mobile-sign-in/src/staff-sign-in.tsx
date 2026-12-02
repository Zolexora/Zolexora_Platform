import React from "react";
import { MobileSignIn } from "./sign-in";

/**
 * Legacy export kept compatible for v2: Track 2 standalone staff sign-in is removed.
 * Scoped Marketplace members sign in via unified Track 1 Zolexora Account credentials.
 */
export function MobileStaffSignIn({
  brand,
  accent = "#111827",
  onSignedIn,
}: {
  brand: string;
  accent?: string;
  onSignedIn: () => void;
}) {
  return <MobileSignIn brand={brand} accent={accent} onSignedIn={onSignedIn} />;
}
