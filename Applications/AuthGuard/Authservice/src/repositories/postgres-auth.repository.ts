import { Db } from "../db.js";
import { normalizeZolexoraId } from "@zolexora/utils";
import {
  AccountRecord,
  IAuthRepository,
  KycDocumentRecord,
  NewAccount,
  OtpPurpose,
  OtpRecord,
  PlatformAdminRecord,
  RevocationType,
} from "./types.js";

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));
const isUniqueViolation = (err: any) => err?.code === "23505";

const ACCOUNT_COLUMNS = `
  id, account_type, zolexora_id, email, phone_number, alt_phone,
  display_name, legal_name, trade_name, firebase_uid, password_hash,
  parent_org_id, product_scope, avatar_url, logo_url, addresses,
  pan_holder_type, business_kind, pan_encrypted, pan_last4, pan_hash,
  address, activity_primary, activity_others, official_activities, mfa_policy,
  status, (email_verified_at IS NOT NULL) AS email_verified,
  (phone_verified_at IS NOT NULL) AS phone_verified, created_at, updated_at
`;

const KYC_COLUMNS = "document_id, owner_id AS user_id, owner_id, org_id, document_type, storage_key, file_size, mime_type, created_at";

function toAccount(row: any): AccountRecord {
  return {
    id: row.id,
    account_type: row.account_type,
    zolexora_id: row.zolexora_id,
    email: row.email ?? null,
    phone_number: row.phone_number ?? null,
    alt_phone: row.alt_phone ?? null,
    display_name: row.display_name,
    legal_name: row.legal_name ?? null,
    trade_name: row.trade_name ?? null,
    firebase_uid: row.firebase_uid ?? null,
    password_hash: row.password_hash,
    parent_org_id: row.parent_org_id ?? null,
    product_scope: row.product_scope ?? null,
    avatar_url: row.avatar_url ?? null,
    logo_url: row.logo_url ?? null,
    addresses: Array.isArray(row.addresses) ? row.addresses : [],
    pan_holder_type: row.pan_holder_type ?? null,
    business_kind: row.business_kind ?? null,
    pan_encrypted: row.pan_encrypted ?? null,
    pan_last4: row.pan_last4 ?? null,
    pan_hash: row.pan_hash ?? null,
    address: row.address ?? null,
    activity_primary: row.activity_primary ?? null,
    activity_others: Array.isArray(row.activity_others) ? row.activity_others : [],
    official_activities: Array.isArray(row.official_activities) ? row.official_activities : [],
    mfa_policy: row.mfa_policy ?? "off",
    status: row.status,
    email_verified: Boolean(row.email_verified),
    phone_verified: Boolean(row.phone_verified),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function toKyc(row: any): KycDocumentRecord {
  return {
    document_id: row.document_id,
    user_id: row.user_id ?? row.owner_id,
    owner_id: row.owner_id,
    org_id: row.org_id || undefined,
    document_type: row.document_type,
    storage_key: row.storage_key,
    file_size: Number(row.file_size),
    mime_type: row.mime_type,
    created_at: iso(row.created_at),
  };
}

/** PostgreSQL repository for Unified Auth v2. */
export class PostgresAuthRepository implements IAuthRepository {
  constructor(
    public readonly authDb: Db,
    private readonly adminDb: Db,
  ) {}

  public async isHealthy(): Promise<boolean> {
    try {
      await Promise.all([this.authDb.query("SELECT 1"), this.adminDb.query("SELECT 1")]);
      return true;
    } catch {
      return false;
    }
  }

  public async close(): Promise<void> {
    await Promise.allSettled([this.authDb.close(), this.adminDb.close()]);
  }

  // One-time codes
  public async saveOtp(otp: OtpRecord): Promise<void> {
    await this.authDb.query(
      `INSERT INTO zolexora_auth_otps (email, purpose, code_hash, payload, attempts, expires_at)
       VALUES ($1, $2, $3, $4::jsonb, 0, to_timestamp($5 / 1000.0))
       ON CONFLICT (email, purpose) DO UPDATE
         SET code_hash = EXCLUDED.code_hash, payload = EXCLUDED.payload, attempts = 0,
             expires_at = EXCLUDED.expires_at, created_at = now()`,
      [otp.email, otp.purpose, otp.code_hash, JSON.stringify(otp.payload), otp.expires_at],
    );
  }

  public async getOtp(email: string, purpose: OtpPurpose): Promise<OtpRecord | null> {
    const res = await this.authDb.query(
      `SELECT email, purpose, code_hash, payload, attempts, extract(epoch from expires_at) * 1000 AS expires_at
       FROM zolexora_auth_otps WHERE email = $1 AND purpose = $2`,
      [email, purpose],
    );
    const row = res.rows[0];
    return row ? { ...row, attempts: Number(row.attempts), expires_at: Number(row.expires_at) } : null;
  }

  public async incrementOtpAttempts(email: string, purpose: OtpPurpose): Promise<void> {
    await this.authDb.query(
      "UPDATE zolexora_auth_otps SET attempts = attempts + 1 WHERE email = $1 AND purpose = $2",
      [email, purpose],
    );
  }

  public async deleteOtp(email: string, purpose: OtpPurpose): Promise<void> {
    await this.authDb.query("DELETE FROM zolexora_auth_otps WHERE email = $1 AND purpose = $2", [email, purpose]);
  }

  // Unified Accounts (Track 1: user | organisation | member)
  public async getAccountById(id: string): Promise<AccountRecord | null> {
    const res = await this.authDb.query(`SELECT ${ACCOUNT_COLUMNS} FROM zolexora_accounts WHERE id::text = $1`, [id]);
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async getAccountByIdentifier(identifier: string): Promise<AccountRecord | null> {
    const clean = identifier.trim();
    const lower = clean.toLowerCase();
    const compactPhone = clean.replace(/[\s\-()]/g, "");
    const res = await this.authDb.query(
      `SELECT ${ACCOUNT_COLUMNS} FROM zolexora_accounts
       WHERE lower(zolexora_id) = $1 OR email = $1 OR phone_number = $2
       LIMIT 1`,
      [lower, compactPhone],
    );
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async getAccountByZolexoraId(zxId: string): Promise<AccountRecord | null> {
    let normalized: string;
    try {
      normalized = normalizeZolexoraId(zxId);
    } catch {
      return null;
    }
    const res = await this.authDb.query(`SELECT ${ACCOUNT_COLUMNS} FROM zolexora_accounts WHERE lower(zolexora_id) = lower($1)`, [
      normalized,
    ]);
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async getAccountByEmail(email: string): Promise<AccountRecord | null> {
    const res = await this.authDb.query(`SELECT ${ACCOUNT_COLUMNS} FROM zolexora_accounts WHERE email = $1`, [
      email.toLowerCase().trim(),
    ]);
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async getAccountByPhone(phoneNumber: string): Promise<AccountRecord | null> {
    const res = await this.authDb.query(`SELECT ${ACCOUNT_COLUMNS} FROM zolexora_accounts WHERE phone_number = $1`, [
      phoneNumber,
    ]);
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async getAccountByFirebaseUid(firebaseUid: string): Promise<AccountRecord | null> {
    const res = await this.authDb.query(`SELECT ${ACCOUNT_COLUMNS} FROM zolexora_accounts WHERE firebase_uid = $1`, [
      firebaseUid,
    ]);
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async isZolexoraIdTaken(zxId: string): Promise<boolean> {
    const res = await this.authDb.query<{ taken: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM zolexora_accounts WHERE lower(zolexora_id) = lower($1)) AS taken",
      [zxId.trim()],
    );
    return res.rows[0]?.taken === true;
  }

  public async linkFirebaseUid(accountId: string, firebaseUid: string): Promise<void> {
    await this.authDb.query(
      "UPDATE zolexora_accounts SET firebase_uid = $2 WHERE id = $1 AND account_type IN ('user', 'organisation') AND firebase_uid IS NULL",
      [accountId, firebaseUid],
    );
  }

  public async createAccount(data: NewAccount): Promise<AccountRecord | null> {
    try {
      return await this.authDb.tx(async (client) => {
        if (data.phone_number && data.phone_verified) {
          // A verified number replaces an unverified phone claim on another account.
          await client.query(
            "UPDATE zolexora_accounts SET phone_number = NULL WHERE phone_number = $1 AND phone_verified_at IS NULL AND email IS NOT NULL",
            [data.phone_number],
          );
        }
        const legal = data.account_type === "organisation" ? (data.legal_name ?? data.display_name) : null;
        const res = await client.query(
          `INSERT INTO zolexora_accounts
             (account_type, zolexora_id, email, phone_number, display_name, legal_name, trade_name,
              firebase_uid, password_hash, email_verified_at, phone_verified_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), CASE WHEN $10 THEN now() ELSE NULL END)
           RETURNING ${ACCOUNT_COLUMNS}`,
          [
            data.account_type,
            data.zolexora_id.toLowerCase().trim(),
            data.email.toLowerCase().trim(),
            data.phone_number ?? null,
            data.display_name,
            legal,
            data.trade_name ?? null,
            data.firebase_uid ?? null,
            data.password_hash,
            Boolean(data.phone_number && data.phone_verified),
          ],
        );
        return toAccount(res.rows[0]);
      });
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  public async updateAccountPasswordByEmail(email: string, passwordHash: string): Promise<AccountRecord | null> {
    const res = await this.authDb.query(
      `UPDATE zolexora_accounts SET password_hash = $2 WHERE email = $1 RETURNING ${ACCOUNT_COLUMNS}`,
      [email.toLowerCase().trim(), passwordHash],
    );
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  public async updateAccountPasswordById(accountId: string, passwordHash: string): Promise<AccountRecord | null> {
    const res = await this.authDb.query(
      `UPDATE zolexora_accounts SET password_hash = $2 WHERE id::text = $1 RETURNING ${ACCOUNT_COLUMNS}`,
      [accountId, passwordHash],
    );
    return res.rows[0] ? toAccount(res.rows[0]) : null;
  }

  // Track 2: Platform Admin
  public async getAdminByIdentifier(identifier: string): Promise<PlatformAdminRecord | null> {
    const res = await this.adminDb.query(
      `SELECT id, zolexora_id, username, email, password_hash, role, permissions, is_platform_admin, status
       FROM platform_admin_users WHERE email = $1 OR username = $1 LIMIT 1`,
      [identifier.toLowerCase().trim()],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...row,
      permissions: Array.isArray(row.permissions) ? row.permissions : [],
      is_platform_admin: Boolean(row.is_platform_admin),
    };
  }

  public async getAdminById(id: string): Promise<PlatformAdminRecord | null> {
    const res = await this.adminDb.query(
      `SELECT id, zolexora_id, username, email, password_hash, role, permissions, is_platform_admin, status
       FROM platform_admin_users WHERE id = $1::uuid LIMIT 1`,
      [id],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...row,
      permissions: Array.isArray(row.permissions) ? row.permissions : [],
      is_platform_admin: Boolean(row.is_platform_admin),
    };
  }

  public async listPlatformAdmins(): Promise<PlatformAdminRecord[]> {
    const res = await this.adminDb.query(
      `SELECT id, zolexora_id, username, email, password_hash, role, permissions, is_platform_admin, status
       FROM platform_admin_users ORDER BY email`,
    );
    return res.rows.map((row) => ({ ...row, permissions: Array.isArray(row.permissions) ? row.permissions : [], is_platform_admin: Boolean(row.is_platform_admin) }));
  }

  public async createPlatformAdmin(data: Pick<PlatformAdminRecord, "zolexora_id" | "username" | "email" | "password_hash" | "role" | "permissions">): Promise<PlatformAdminRecord | null> {
    try {
      const res = await this.adminDb.query(
        `INSERT INTO platform_admin_users (zolexora_id, username, email, password_hash, role, permissions, is_platform_admin, status)
         VALUES ($1, $2, $3, $4, $5, $6, true, 'active')
         RETURNING id, zolexora_id, username, email, password_hash, role, permissions, is_platform_admin, status`,
        [data.zolexora_id, data.username, data.email, data.password_hash, data.role, JSON.stringify(data.permissions)],
      );
      const row = res.rows[0];
      return row ? { ...row, permissions: Array.isArray(row.permissions) ? row.permissions : [], is_platform_admin: Boolean(row.is_platform_admin) } : null;
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  public async updatePlatformAdmin(id: string, role: string, status: PlatformAdminRecord["status"]): Promise<PlatformAdminRecord | null> {
    const res = await this.adminDb.query(
      `UPDATE platform_admin_users SET role = $2, status = $3 WHERE id = $1::uuid
       RETURNING id, zolexora_id, username, email, password_hash, role, permissions, is_platform_admin, status`,
      [id, role, status],
    );
    const row = res.rows[0];
    return row ? { ...row, permissions: Array.isArray(row.permissions) ? row.permissions : [], is_platform_admin: Boolean(row.is_platform_admin) } : null;
  }

  // Revocation
  public async revokeToken(
    targetId: string,
    revocationType: RevocationType,
    reason: string,
    actorId: string,
    opts?: { minTimestampMs?: number },
  ) {
    const minMs = opts?.minTimestampMs ?? Date.now();
    return this.authDb.tx(async (client) => {
      const res = await client.query(
        `INSERT INTO auth_revocations (target_id, revocation_type, reason, actor_id, revoked_at)
         VALUES (
           $1, $2, $3, $4,
           GREATEST(
             clock_timestamp(),
             to_timestamp($5::double precision / 1000.0),
             CASE
               WHEN $2 = 'user_all_tokens' THEN COALESCE(
                 (SELECT MAX(revoked_at) + interval '2 milliseconds'
                  FROM auth_revocations
                  WHERE target_id = $1 AND revocation_type = 'user_all_tokens'),
                 to_timestamp(0)
               )
               ELSE to_timestamp(0)
             END
           )
         )
         RETURNING round(extract(epoch from revoked_at) * 1000)::double precision AS revoked_at_ms`,
        [targetId, revocationType, reason, actorId, minMs],
      );
      await client.query(
        `INSERT INTO zolexora_auth_audit_logs (actor_id, action, target_id, details)
         VALUES ($1, 'TOKEN_REVOCATION', $2, $3::jsonb)`,
        [actorId, targetId, JSON.stringify({ reason, revocation_type: revocationType })],
      );
      return { target_id: targetId, revoked_at: Number(res.rows[0].revoked_at_ms) };
    });
  }

  public async isTokenRevoked(
    uid: string,
    jti: string,
    issuedAtSeconds: number,
    issuedAtMs?: number,
    _tokenType?: string,
  ): Promise<boolean> {
    const res = await this.authDb.query(
      `SELECT 1 FROM auth_revocations
       WHERE (revocation_type = 'single_token' AND target_id = $2)
          OR (
            revocation_type = 'user_all_tokens'
            AND target_id = $1
            AND CASE
              WHEN $4::double precision IS NOT NULL THEN round(extract(epoch from revoked_at) * 1000) >= $4::double precision
              ELSE floor(extract(epoch from revoked_at)) >= $3
            END
          )
       LIMIT 1`,
      [uid, jti, issuedAtSeconds, issuedAtMs ?? null],
    );
    return res.rows.length > 0;
  }

  public async isSessionActive(sessionId: string): Promise<boolean> {
    const res = await this.authDb.query(
      "SELECT 1 FROM zolexora_sessions WHERE id::text = $1 AND revoked_at IS NULL AND expires_at > now()",
      [sessionId],
    );
    return res.rows.length > 0;
  }

  // KYC
  public async saveKycDocument(doc: KycDocumentRecord): Promise<KycDocumentRecord> {
    const acc = await this.getAccountByZolexoraId(doc.owner_id);
    const res = await this.authDb.query(
      `INSERT INTO zolexora_kyc_documents (document_id, account_id, owner_id, org_id, document_type, storage_key, file_size, mime_type, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING ${KYC_COLUMNS}`,
      [
        doc.document_id,
        acc?.id ?? null,
        doc.owner_id,
        doc.org_id ?? null,
        doc.document_type ?? "id_document",
        doc.storage_key,
        doc.file_size,
        doc.mime_type,
        doc.created_at,
      ],
    );
    return toKyc(res.rows[0]);
  }

  public async getKycDocument(documentId: string): Promise<KycDocumentRecord | null> {
    const res = await this.authDb.query(`SELECT ${KYC_COLUMNS} FROM zolexora_kyc_documents WHERE document_id = $1`, [
      documentId,
    ]);
    return res.rows[0] ? toKyc(res.rows[0]) : null;
  }
}
