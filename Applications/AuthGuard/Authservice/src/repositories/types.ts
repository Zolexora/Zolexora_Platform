export type AccountStatus = "active" | "suspended" | "deactivated" | "pending";
export type AccountType = "user" | "organisation" | "member";

export interface AccountRecord {
  id: string;
  account_type: AccountType;
  zolexora_id: string;
  email: string | null;
  phone_number: string | null;
  alt_phone: string | null;
  display_name: string;
  legal_name: string | null;
  trade_name: string | null;
  firebase_uid: string | null;
  password_hash: string;
  parent_org_id: string | null;
  product_scope: string | null;
  avatar_url: string | null;
  logo_url: string | null;
  addresses: any[];
  pan_holder_type: string | null;
  business_kind: string | null;
  pan_encrypted: string | null;
  pan_last4: string | null;
  pan_hash: string | null;
  address: Record<string, string | null> | null;
  activity_primary: string | null;
  activity_others: string[];
  official_activities: string[];
  mfa_policy: "off" | "optional" | "required";
  status: AccountStatus;
  email_verified: boolean;
  phone_verified: boolean;
  created_at: string;
  updated_at: string;
}

export interface PlatformAdminRecord {
  id: string;
  zolexora_id: string;
  username: string;
  email: string;
  password_hash: string;
  role: string;
  permissions: string[];
  is_platform_admin: boolean;
  status: "active" | "suspended" | "deactivated";
}

export type OtpPurpose = "signup" | "reset" | "password_reset";

export interface OtpRecord {
  email: string;
  purpose: OtpPurpose;
  code_hash: string;
  payload: Record<string, any>;
  attempts: number;
  expires_at: number; // epoch ms
}

export interface KycDocumentRecord {
  document_id: string;
  user_id: string;
  owner_id: string;
  org_id?: string;
  document_type?: string;
  storage_key: string;
  file_size: number;
  mime_type: string;
  created_at: string;
  updated_at?: string;
}

export type RevocationType = "user_all_tokens" | "single_token";

export interface NewAccount {
  account_type: "user" | "organisation";
  zolexora_id: string;
  email: string;
  phone_number?: string;
  phone_verified: boolean;
  display_name: string;
  legal_name?: string | null;
  trade_name?: string | null;
  firebase_uid?: string;
  password_hash: string;
}

export interface IAuthRepository {
  isHealthy(): Promise<boolean>;
  close(): Promise<void>;

  // One-time codes (signup verification, password reset)
  saveOtp(otp: OtpRecord): Promise<void>;
  getOtp(email: string, purpose: OtpPurpose): Promise<OtpRecord | null>;
  incrementOtpAttempts(email: string, purpose: OtpPurpose): Promise<void>;
  deleteOtp(email: string, purpose: OtpPurpose): Promise<void>;

  // Track 1: Unified Accounts (user | organisation | member)
  getAccountById(id: string): Promise<AccountRecord | null>;
  getAccountByIdentifier(identifier: string): Promise<AccountRecord | null>;
  getAccountByZolexoraId(zxId: string): Promise<AccountRecord | null>;
  getAccountByEmail(email: string): Promise<AccountRecord | null>;
  getAccountByPhone(phoneNumber: string): Promise<AccountRecord | null>;
  getAccountByFirebaseUid(firebaseUid: string): Promise<AccountRecord | null>;
  isZolexoraIdTaken(zxId: string): Promise<boolean>;
  linkFirebaseUid(accountId: string, firebaseUid: string): Promise<void>;
  createAccount(data: NewAccount): Promise<AccountRecord | null>;
  updateAccountPasswordByEmail(email: string, passwordHash: string): Promise<AccountRecord | null>;
  updateAccountPasswordById(accountId: string, passwordHash: string): Promise<AccountRecord | null>;

  // Track 2: Platform Admin
  getAdminByIdentifier(identifier: string): Promise<PlatformAdminRecord | null>;
  getAdminById(id: string): Promise<PlatformAdminRecord | null>;
  listPlatformAdmins(): Promise<PlatformAdminRecord[]>;
  createPlatformAdmin(data: Pick<PlatformAdminRecord, "zolexora_id" | "username" | "email" | "password_hash" | "role" | "permissions">): Promise<PlatformAdminRecord | null>;
  updatePlatformAdmin(id: string, role: string, status: PlatformAdminRecord["status"]): Promise<PlatformAdminRecord | null>;

  // Revocation & Sessions
  revokeToken(
    targetId: string,
    revocationType: RevocationType,
    reason: string,
    actorId: string,
    opts?: { minTimestampMs?: number },
  ): Promise<{ target_id: string; revoked_at: number }>;
  isTokenRevoked(uid: string, jti: string, issuedAtSeconds: number, issuedAtMs?: number, tokenType?: string): Promise<boolean>;
  isSessionActive(sessionId: string): Promise<boolean>;

  // KYC Storage
  saveKycDocument(doc: KycDocumentRecord): Promise<KycDocumentRecord>;
  getKycDocument(documentId: string): Promise<KycDocumentRecord | null>;
}
