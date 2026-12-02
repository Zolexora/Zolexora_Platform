import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  type ConfirmationResult,
} from 'firebase/auth';
import { getFirebaseWebConfig } from './env';

let cachedApp: FirebaseApp | null = null;

function ensureFirebase(): FirebaseApp | null {
  if (cachedApp) return cachedApp;
  const existing = getApps()[0];
  if (existing) {
    cachedApp = existing;
    return existing;
  }
  const cfg = getFirebaseWebConfig();
  if (!cfg) return null;
  cachedApp = initializeApp(cfg);
  return cachedApp;
}

export function isFirebaseReady(): boolean {
  return getFirebaseWebConfig() !== null;
}

export async function signInGoogleIdToken(): Promise<string> {
  const app = ensureFirebase();
  if (!app) throw new Error('Google sign-in is not configured in this environment.');
  const auth = getAuth(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user.getIdToken();
}

export async function sendPhoneSmsCode(
  phoneE164: string,
  recaptchaContainerId: string,
): Promise<ConfirmationResult> {
  const app = ensureFirebase();
  if (!app) throw new Error('SMS verification is not configured in this environment.');
  const auth = getAuth(app);
  const verifier = new RecaptchaVerifier(auth, recaptchaContainerId, { size: 'invisible' });
  return signInWithPhoneNumber(auth, phoneE164, verifier);
}
