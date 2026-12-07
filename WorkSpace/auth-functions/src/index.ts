import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import express, { Request, Response } from "express";
import cors from "cors";
import * as crypto from "crypto";
import { RegistrationStateMachine, RegistrationAttemptData, SignupMethod, TargetPlatform } from "./state-machine";

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const auth = admin.auth();
const app = express();

const allowedCorsOrigins = (process.env.CORS_ORIGINS || "https://myaccount.zolexora.com,https://zolexora.com")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (allowedCorsOrigins.includes(origin) || /^https:\/\/[a-z0-9-]+\.zolexora\.com$/i.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
  }),
);
app.use(express.json());

// Helper to generate canonical Zolexora ID
function generateZolexoraId(): string {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const pick = (len: number) =>
    Array.from({ length: len }, () => chars[crypto.randomInt(0, chars.length)]).join("");
  return `ZX-${pick(4)}-${pick(4)}-${pick(4)}`;
}

// Log security audit event
async function logSecurityEvent(
  eventType: string,
  platform: TargetPlatform,
  uid: string | null = null,
  metadata: Record<string, unknown> = {}
) {
  try {
    const eventId = `sec_${crypto.randomUUID()}`;
    await db.collection("securityEvents").doc(eventId).set({
      eventId,
      eventType,
      platform,
      uid,
      timestamp: new Date().toISOString(),
      metadata,
    });
  } catch (err) {
    console.error("Failed to log security event:", err);
  }
}

// -----------------------------------------------------------------------
// 1. Start Registration Attempt
// -----------------------------------------------------------------------
app.post("/registration/start", async (req: Request, res: Response) => {
  try {
    const { signupMethod, platform, email: requestedEmail, phoneNumber, uid: requestedUid, idToken } = req.body as {
      signupMethod: SignupMethod;
      platform: TargetPlatform;
      email?: string;
      phoneNumber?: string;
      uid?: string;
      idToken?: string;
    };

    if (!["google", "email", "mobile"].includes(signupMethod)
      || !["web", "android", "ios"].includes(platform)
      || (requestedEmail !== undefined && typeof requestedEmail !== "string")
      || (phoneNumber !== undefined && typeof phoneNumber !== "string")
      || (requestedUid !== undefined && typeof requestedUid !== "string")) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Invalid signupMethod or platform" });
    }

    let uid: string | null = null;
    let email = requestedEmail ? requestedEmail.trim().toLowerCase() : null;
    let emailVerified = false;
    if (signupMethod === "google") {
      if (typeof idToken !== "string" || !idToken) {
        return res.status(401).json({ code: "AUTH_UNAUTHORIZED", message: "A valid Firebase sign-in token is required." });
      }
      let decoded: admin.auth.DecodedIdToken;
      try {
        decoded = await auth.verifyIdToken(idToken, true);
      } catch {
        return res.status(401).json({ code: "AUTH_UNAUTHORIZED", message: "A valid Firebase sign-in token is required." });
      }
      const firebaseClaims = decoded.firebase as { sign_in_provider?: string } | undefined;
      if (firebaseClaims?.sign_in_provider !== "google.com" || decoded.email_verified !== true || !decoded.email) {
        return res.status(403).json({ code: "AUTH_GOOGLE_IDENTITY_REQUIRED", message: "Sign in with a verified Google account to continue." });
      }
      if (requestedUid && requestedUid !== decoded.uid) {
        return res.status(403).json({ code: "AUTH_IDENTITY_MISMATCH", message: "The supplied identity does not match the signed-in account." });
      }
      uid = decoded.uid;
      email = decoded.email.toLowerCase();
      emailVerified = true;
    } else if (requestedUid) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "UID cannot be supplied for this signup method." });
    }

    const attemptId = `reg_${crypto.randomUUID()}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString(); // 1 hour TTL

    const attemptData: RegistrationAttemptData = {
      attemptId,
      uid,
      signupMethod,
      platform,
      status: "contact_verification",
      email,
      emailVerified,
      phoneNumber: phoneNumber ? phoneNumber.trim() : null,
      phoneVerified: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt,
    };

    await db.collection("registrationAttempts").doc(attemptId).set(attemptData);
    await logSecurityEvent("signup_started", platform, uid, { signupMethod, attemptId });

    return res.status(200).json({
      success: true,
      data: {
        attemptId,
        status: attemptData.status,
        emailVerified: attemptData.emailVerified,
        phoneVerified: attemptData.phoneVerified,
        expiresAt,
      },
    });
  } catch (err: any) {
    console.error("Error starting registration:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

// -----------------------------------------------------------------------
// 2. Custom Email Challenge: Send Email OTP
// -----------------------------------------------------------------------
app.post("/registration/email/send-otp", async (req: Request, res: Response) => {
  try {
    const { attemptId, email } = req.body as { attemptId: string; email: string };
    if (!attemptId || !email) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Missing attemptId or email" });
    }

    const attemptRef = db.collection("registrationAttempts").doc(attemptId);
    const snap = await attemptRef.get();
    if (!snap.exists) {
      return res.status(404).json({ code: "AUTH_REGISTRATION_NOT_FOUND", message: "Registration attempt not found" });
    }

    const attempt = snap.data() as RegistrationAttemptData;
    if (RegistrationStateMachine.isExpired(attempt)) {
      return res.status(410).json({ code: "AUTH_REGISTRATION_EXPIRED", message: "Registration attempt has expired" });
    }

    const admincoreUrl = process.env.ADMINCORE_EMAIL_ROUTER_URL;
    const admincoreProductKey = process.env.ADMINCORE_EMAIL_PRODUCT_KEY;
    const resendKey = process.env.ZOLEXORA_PRODUCTION_RESEND_API_KEY || process.env.RESEND_API_KEY;
    const resendFrom = process.env.AUTH_FROM_EMAIL;
    if (Boolean(admincoreUrl) !== Boolean(admincoreProductKey)) {
      console.error("Email OTP disabled: configure both ADMINCORE_EMAIL_ROUTER_URL and ADMINCORE_EMAIL_PRODUCT_KEY.");
      return res.status(503).json({ code: "AUTH_EMAIL_DELIVERY_UNAVAILABLE", message: "Email delivery is not configured." });
    }
    if (admincoreUrl) {
      try {
        const parsedUrl = new URL(admincoreUrl);
        const host = parsedUrl.hostname.toLowerCase();
        const loopback = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(host) || host.endsWith(".localhost");
        const localHttp = (process.env.NODE_ENV === "development" || process.env.FUNCTIONS_EMULATOR === "true") &&
          parsedUrl.protocol === "http:" && loopback;
        if ((!localHttp && parsedUrl.protocol !== "https:") || parsedUrl.pathname !== "/api/email/dispatch" ||
            !parsedUrl.hostname || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
          throw new Error("invalid URL");
        }
      } catch {
        console.error("Email OTP disabled: ADMINCORE_EMAIL_ROUTER_URL must be the secure /api/email/dispatch URL.");
        return res.status(503).json({ code: "AUTH_EMAIL_DELIVERY_UNAVAILABLE", message: "Email delivery is not configured." });
      }
    }
    if (!admincoreUrl && (!resendKey || !resendFrom)) {
      console.error("Email OTP disabled: configure the Admincore email pair or both Resend key and AUTH_FROM_EMAIL.");
      return res.status(503).json({ code: "AUTH_EMAIL_DELIVERY_UNAVAILABLE", message: "Email delivery is not configured." });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const otp = RegistrationStateMachine.generateOtp();
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = RegistrationStateMachine.hashOtp(otp, salt);
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(); // 10 minutes

    await attemptRef.update({
      email: normalizedEmail,
      emailOtpHash: hash,
      emailOtpSalt: salt,
      emailOtpExpiresAt: otpExpiresAt,
      emailOtpAttempts: 0,
      updatedAt: new Date().toISOString(),
    });

    const subject = "Your Zolexora Verification Code";
    const html = `<div style="font-family:sans-serif;padding:24px;background:#090d16;color:#ffffff;border-radius:8px;">
      <h2 style="color:#6366f1;">Zolexora Platform Identity</h2>
      <p>Your one-time email verification code is:</p>
      <h1 style="font-size:36px;letter-spacing:6px;color:#38bdf8;">${otp}</h1>
      <p style="color:#94a3b8;font-size:14px;">This code expires in 10 minutes. If you did not request this, please ignore this email.</p>
    </div>`;
    const text = `Your Zolexora verification code is ${otp}. It expires in 10 minutes. If you did not request this, please ignore this email.`;

    try {
      let response: globalThis.Response;
      if (admincoreUrl && admincoreProductKey) {
        const emailPayload = {
          product: "authguard",
          to: [normalizedEmail],
          subject,
          html_content: html,
          text_content: text,
        };
        const idempotencyKey = crypto.createHmac("sha256", admincoreProductKey)
          .update(JSON.stringify(emailPayload))
          .digest("hex");
        response = await fetch(admincoreUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Product-Key": admincoreProductKey,
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify(emailPayload),
          redirect: "error",
          signal: AbortSignal.timeout(35_000),
        });
        const result = response.ok
          ? await response.json().catch(() => null) as { success?: unknown; status?: unknown } | null
          : null;
        if (!response.ok || result?.success !== true || result.status !== "sent") {
          throw new Error("Central email delivery was not confirmed.");
        }
      } else {
        response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { "Authorization": `Bearer ${resendKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: resendFrom, to: [normalizedEmail], subject, html, text }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error("Resend rejected email delivery.");
      }
    } catch {
      console.error("Email OTP delivery failed or was not confirmed.");
      return res.status(502).json({ code: "AUTH_EMAIL_DELIVERY_FAILED", message: "Could not confirm email delivery." });
    }

    await logSecurityEvent("email_otp_sent", attempt.platform, attempt.uid, { attemptId, email: normalizedEmail });

    return res.status(200).json({
      success: true,
      message: "Verification code sent to email",
      data: { expiresInSeconds: 600 },
    });
  } catch (err: any) {
    console.error("Error sending email OTP:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

// -----------------------------------------------------------------------
// 3. Custom Email Challenge: Verify Email OTP
// -----------------------------------------------------------------------
app.post("/registration/email/verify-otp", async (req: Request, res: Response) => {
  try {
    const { attemptId, otp } = req.body as { attemptId: string; otp: string };
    if (typeof attemptId !== "string" || !attemptId || typeof otp !== "string" || !otp) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Missing attemptId or otp" });
    }

    const attemptRef = db.collection("registrationAttempts").doc(attemptId);
    const MAX_OTP_ATTEMPTS = 5;
    const verification = await db.runTransaction<
      | { httpStatus: 200; attempt: RegistrationAttemptData; data: { emailVerified: true; phoneVerified: boolean; status: string } }
      | { httpStatus: 400 | 404 | 410 | 429; code: string; message: string }
    >(async (transaction) => {
      const snap = await transaction.get(attemptRef);
      if (!snap.exists) return { httpStatus: 404, code: "AUTH_REGISTRATION_NOT_FOUND", message: "Registration attempt not found" };

      const attempt = snap.data() as RegistrationAttemptData;
      if (RegistrationStateMachine.isExpired(attempt)) {
        return { httpStatus: 410, code: "AUTH_REGISTRATION_EXPIRED", message: "Registration attempt expired" };
      }
      if (!attempt.emailOtpHash || !attempt.emailOtpSalt || !attempt.emailOtpExpiresAt) {
        return { httpStatus: 400, code: "AUTH_OTP_NOT_REQUESTED", message: "No active verification code found" };
      }
      if (Date.now() > Date.parse(attempt.emailOtpExpiresAt)) {
        return { httpStatus: 400, code: "AUTH_OTP_INVALID_OR_EXPIRED", message: "Verification code expired" };
      }

      const attempts = Number.isInteger(attempt.emailOtpAttempts) && (attempt.emailOtpAttempts ?? 0) >= 0
        ? attempt.emailOtpAttempts ?? 0
        : 0;
      if (attempts >= MAX_OTP_ATTEMPTS) {
        return { httpStatus: 429, code: "AUTH_OTP_LOCKED", message: "Too many invalid verification attempts. Please request a new code." };
      }

      const cleanOtp = otp.trim();
      const isValid = /^\d{6}$/.test(cleanOtp)
        && RegistrationStateMachine.verifyOtp(cleanOtp, attempt.emailOtpSalt, attempt.emailOtpHash);
      if (!isValid) {
        const nextAttempts = attempts + 1;
        const updateData: Record<string, unknown> = { emailOtpAttempts: nextAttempts };
        if (nextAttempts >= MAX_OTP_ATTEMPTS) {
          updateData.emailOtpHash = admin.firestore.FieldValue.delete();
          updateData.emailOtpSalt = admin.firestore.FieldValue.delete();
          updateData.emailOtpExpiresAt = admin.firestore.FieldValue.delete();
        }
        transaction.update(attemptRef, updateData);
        return nextAttempts >= MAX_OTP_ATTEMPTS
          ? { httpStatus: 429, code: "AUTH_OTP_LOCKED", message: "Too many invalid verification attempts. Please request a new code." }
          : { httpStatus: 400, code: "AUTH_OTP_INVALID_OR_EXPIRED", message: "Invalid verification code" };
      }

      const nextStatus = attempt.phoneVerified ? "profile_pending" : "contact_verification";
      transaction.update(attemptRef, {
        emailVerified: true,
        status: nextStatus,
        emailOtpHash: admin.firestore.FieldValue.delete(),
        emailOtpSalt: admin.firestore.FieldValue.delete(),
        emailOtpExpiresAt: admin.firestore.FieldValue.delete(),
        emailOtpAttempts: admin.firestore.FieldValue.delete(),
        updatedAt: new Date().toISOString(),
      });
      return {
        httpStatus: 200,
        attempt,
        data: { emailVerified: true, phoneVerified: attempt.phoneVerified, status: nextStatus },
      };
    });

    if (verification.httpStatus !== 200) {
      return res.status(verification.httpStatus).json({ code: verification.code, message: verification.message });
    }

    await logSecurityEvent("email_otp_verified", verification.attempt.platform, verification.attempt.uid, { attemptId });

    return res.status(200).json({
      success: true,
      data: verification.data,
    });
  } catch (err: any) {
    console.error("Error verifying email OTP:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

// -----------------------------------------------------------------------
// 4. Android Firebase PNV Verification Adapter
// -----------------------------------------------------------------------
app.post("/registration/pnv/verify", async (req: Request, res: Response) => {
  try {
    const { attemptId, pnvToken, phoneNumber } = req.body as {
      attemptId: string;
      pnvToken: string;
      phoneNumber: string;
    };

    if (!attemptId || !pnvToken || !phoneNumber) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Missing attemptId, pnvToken, or phoneNumber" });
    }

    const attemptRef = db.collection("registrationAttempts").doc(attemptId);
    const snap = await attemptRef.get();
    if (!snap.exists) {
      return res.status(404).json({ code: "AUTH_REGISTRATION_NOT_FOUND", message: "Attempt not found" });
    }

    const attempt = snap.data() as RegistrationAttemptData;
    if (RegistrationStateMachine.isExpired(attempt)) {
      return res.status(410).json({ code: "AUTH_REGISTRATION_EXPIRED", message: "Registration expired" });
    }

    const cleanPhone = phoneNumber.trim();
    // Verify the Firebase ID token from phone/PNV auth and confirm the verified phone matches
    let isPnvValid = false;
    try {
      const decoded = await auth.verifyIdToken(pnvToken);
      isPnvValid = Boolean(decoded.phone_number && decoded.phone_number === cleanPhone);
    } catch {
      isPnvValid = false;
    }
    if (!isPnvValid) {
      return res.status(400).json({
        code: "AUTH_PNV_FAILED",
        message: "Carrier phone number verification failed. Please fallback to SMS OTP.",
        fallbackToSms: true,
      });
    }
    const nextStatus = attempt.emailVerified ? "profile_pending" : "contact_verification";

    await attemptRef.update({
      phoneNumber: cleanPhone,
      phoneVerified: true,
      phoneVerificationMethod: "firebase_pnv",
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });

    await logSecurityEvent("phone_pnv_verified", attempt.platform, attempt.uid, { attemptId, phoneNumber: cleanPhone });

    return res.status(200).json({
      success: true,
      data: {
        phoneVerified: true,
        emailVerified: attempt.emailVerified,
        status: nextStatus,
      },
    });
  } catch (err: any) {
    console.error("Error in PNV verification:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message, fallbackToSms: true });
  }
});

// -----------------------------------------------------------------------
// 5. Firebase Phone SMS OTP Verification Linker
// -----------------------------------------------------------------------
app.post("/registration/phone/verify-sms", async (req: Request, res: Response) => {
  try {
    const { attemptId, idToken } = req.body as { attemptId: string; idToken: string };
    if (!attemptId || !idToken) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Missing attemptId or idToken" });
    }

    const decoded = await auth.verifyIdToken(idToken);
    if (!decoded.phone_number) {
      return res.status(400).json({ code: "AUTH_PHONE_NOT_VERIFIED", message: "Token does not contain verified phone number" });
    }

    const attemptRef = db.collection("registrationAttempts").doc(attemptId);
    const snap = await attemptRef.get();
    if (!snap.exists) {
      return res.status(404).json({ code: "AUTH_REGISTRATION_NOT_FOUND", message: "Attempt not found" });
    }

    const attempt = snap.data() as RegistrationAttemptData;
    const nextStatus = attempt.emailVerified ? "profile_pending" : "contact_verification";

    await attemptRef.update({
      phoneNumber: decoded.phone_number,
      phoneVerified: true,
      phoneVerificationMethod: "firebase_sms_otp",
      uid: attempt.uid || decoded.uid,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });

    await logSecurityEvent("phone_sms_verified", attempt.platform, decoded.uid, { attemptId, phoneNumber: decoded.phone_number });

    return res.status(200).json({
      success: true,
      data: {
        phoneVerified: true,
        emailVerified: attempt.emailVerified,
        status: nextStatus,
      },
    });
  } catch (err: any) {
    console.error("Error verifying phone SMS token:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

// -----------------------------------------------------------------------
// 6. Finalize Registration & Profile Creation
// -----------------------------------------------------------------------
app.post("/registration/finalize", async (req: Request, res: Response) => {
  try {
    const { attemptId, displayName, password } = req.body as {
      attemptId: string;
      displayName: string;
      password?: string;
    };

    if (!attemptId || !displayName) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Missing attemptId or displayName" });
    }

    const attemptRef = db.collection("registrationAttempts").doc(attemptId);
    const snap = await attemptRef.get();
    if (!snap.exists) {
      return res.status(404).json({ code: "AUTH_REGISTRATION_NOT_FOUND", message: "Attempt not found" });
    }

    const attempt = snap.data() as RegistrationAttemptData;

    // Both contacts must be verified before finalization
    if (!attempt.emailVerified || !attempt.phoneVerified || !attempt.email || !attempt.phoneNumber) {
      return res.status(400).json({
        code: "AUTH_VERIFICATION_REQUIRED",
        message: "Both email and phone number must be verified prior to account finalization.",
      });
    }

    let canonicalUid = attempt.uid;

    // If account not created yet, create in Firebase Auth
    if (!canonicalUid) {
      try {
        const newUser = await auth.createUser({
          email: attempt.email,
          phoneNumber: attempt.phoneNumber,
          displayName: displayName.trim(),
          password: password || undefined,
          emailVerified: true,
        });
        canonicalUid = newUser.uid;
      } catch (createErr: any) {
        if (createErr.code === "auth/email-already-exists" || createErr.code === "auth/phone-number-already-exists") {
          return res.status(409).json({
            code: "AUTH_ACCOUNT_EXISTS",
            message: "An account with this email or phone number already exists. Please sign in instead.",
          });
        }
        throw createErr;
      }
    } else {
      // User signed up with Google or Phone first: update profile & password
      const updatePayload: admin.auth.UpdateRequest = {
        displayName: displayName.trim(),
      };
      if (password) {
        updatePayload.password = password;
      }
      if (attempt.phoneNumber) {
        updatePayload.phoneNumber = attempt.phoneNumber;
      }
      await auth.updateUser(canonicalUid, updatePayload);
    }

    const zolexoraId = generateZolexoraId();
    const nowIso = new Date().toISOString();

    const userProfile = {
      uid: canonicalUid,
      zolexora_id: zolexoraId,
      email: attempt.email,
      phone_number: attempt.phoneNumber,
      display_name: displayName.trim(),
      email_verified: true,
      phone_verified: true,
      onboarding_completed: true,
      status: "active",
      created_at: nowIso,
      updated_at: nowIso,
    };

    // Atomic batch write
    const batch = db.batch();
    batch.set(db.collection("users").doc(canonicalUid), userProfile, { merge: true });
    batch.update(attemptRef, {
      status: "active",
      uid: canonicalUid,
      zolexoraId,
      displayName: displayName.trim(),
      updatedAt: nowIso,
    });
    await batch.commit();

    await logSecurityEvent("signup_completed", attempt.platform, canonicalUid, { attemptId, zolexoraId });

    // Generate Firebase Custom Token for immediate authenticated session
    const customToken = await auth.createCustomToken(canonicalUid);

    return res.status(200).json({
      success: true,
      data: {
        customToken,
        user: userProfile,
      },
    });
  } catch (err: any) {
    console.error("Error finalizing registration:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

// -----------------------------------------------------------------------
// 7. Mobile + Password Login
// -----------------------------------------------------------------------
app.post("/login/mobile-password", async (req: Request, res: Response) => {
  try {
    const { phoneNumber, password } = req.body as { phoneNumber: string; password: string };
    if (!phoneNumber || !password) {
      return res.status(400).json({ code: "AUTH_INVALID_REQUEST", message: "Missing phoneNumber or password" });
    }

    // Lookup Firebase Auth user by verified phone number
    let userRecord: admin.auth.UserRecord;
    try {
      userRecord = await auth.getUserByPhoneNumber(phoneNumber.trim());
    } catch {
      return res.status(404).json({ code: "AUTH_INVALID_CREDENTIALS", message: "Invalid mobile number or password" });
    }

    // Verify user profile exists in Firestore and is active
    const userSnap = await db.collection("users").doc(userRecord.uid).get();
    if (!userSnap.exists) {
      return res.status(404).json({ code: "AUTH_USER_NOT_FOUND", message: "Account profile not found" });
    }

    const profile = userSnap.data();
    if (profile?.status !== "active") {
      return res.status(403).json({ code: "AUTH_UNAUTHORIZED", message: "Account is not active" });
    }

    // Verify password against Firebase Identity Toolkit (fail closed if not possible)
    const firebaseApiKey = process.env.FIREBASE_WEB_API_KEY;
    if (!userRecord.email || !firebaseApiKey) {
      return res.status(401).json({
        code: "AUTH_PASSWORD_VERIFICATION_UNAVAILABLE",
        message: "Password login is unavailable for this account. Please sign in with OTP or email.",
      });
    }

    const verifyResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: userRecord.email, password, returnSecureToken: false }),
      },
    );
    if (!verifyResp.ok) {
      await logSecurityEvent("login_failed", "web", userRecord.uid, { method: "mobile_password" });
      return res.status(401).json({ code: "AUTH_INVALID_CREDENTIALS", message: "Invalid mobile number or password" });
    }

    // Issue custom token upon verified password credential
    const customToken = await auth.createCustomToken(userRecord.uid);
    await logSecurityEvent("login_success", "web", userRecord.uid, { method: "mobile_password" });

    return res.status(200).json({
      success: true,
      data: {
        customToken,
        user: profile,
      },
    });
  } catch (err: any) {
    console.error("Error in mobile password login:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

// -----------------------------------------------------------------------
// 8. Application Password Setup (For Google/Phone accounts)
// -----------------------------------------------------------------------
app.post("/account/setup-password", async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({ code: "AUTH_UNAUTHORIZED", message: "Missing Authorization header" });
    }

    const idToken = authHeader.split("Bearer ")[1];
    const decoded = await auth.verifyIdToken(idToken);
    const { password } = req.body as { password: string };

    if (typeof password !== "string" || password.length < 12 || Buffer.byteLength(password, "utf8") > 1024) {
      return res.status(400).json({
        code: "AUTH_PASSWORD_POLICY_VIOLATION",
        message: "Password must be at least 12 characters and no more than 1024 bytes.",
      });
    }

    await auth.updateUser(decoded.uid, { password });
    await logSecurityEvent("password_changed", "web", decoded.uid);

    return res.status(200).json({
      success: true,
      message: "Application password configured successfully",
    });
  } catch (err: any) {
    console.error("Error setting password:", err);
    return res.status(500).json({ code: "AUTH_INTERNAL_ERROR", message: err.message });
  }
});

export const api = functions.https.onRequest(app);
