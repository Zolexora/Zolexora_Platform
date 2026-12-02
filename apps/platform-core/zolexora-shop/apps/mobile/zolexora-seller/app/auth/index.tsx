import { SafeAreaView } from "react-native";
import { useRouter } from "expo-router";
import { MobileSignIn } from "@zolexora/shop-mobile-sign-in";

/** Unified v2 Zolexora Account sign-in for Seller owners and scoped members. */
export default function AuthScreen() {
  const router = useRouter();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: "#FAFAF8" }}>
      <MobileSignIn
        brand="Zolexora Seller"
        accent="#FFB800"
        onSignedIn={() => router.replace("/organisations")}
      />
    </SafeAreaView>
  );
}
