import { Db } from "../db.js";

export interface SessionRow {
  id: string;
  account_id: string;
  product: string | null;
  refresh_hash: string;
  prev_refresh_hash: string | null;
  mfa_at: Date | null;
  user_agent: string | null;
  ip: string | null;
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: string | null;
}

export interface MfaFactorRow {
  id: string;
  account_id: string;
  secret_encrypted: string;
  confirmed_at: Date | null;
  last_used_step: string | null;
}

export interface OAuthCodeRow {
  id: string;
  code_hash: string;
  account_id: string;
  parent_session_id: string | null;
  product: string;
  redirect_uri: string;
  code_challenge: string;
  mfa_at: Date | null;
  expires_at: Date;
  consumed_at: Date | null;
}

export interface AdminOAuthCodeRow {
  code_hash: string;
  admin_id: string;
  parent_token_jti: string;
  parent_token_iat: number | string;
  parent_token_iat_ms: number | string;
  product: string;
  redirect_uri: string;
  code_challenge: string;
  expires_at: Date;
  consumed_at: Date | null;
}

const SESSION_COLS = `id, account_id, product, refresh_hash, prev_refresh_hash, mfa_at, user_agent, ip,
  created_at, last_used_at, expires_at, revoked_at, revoked_reason`;

/** Unified sessions, OAuth PKCE codes, MFA factors, and DB-backed login lockout. */
export class SecurityStore {
  constructor(private readonly db: Db) {}

  // ── Sessions ──────────────────────────────────────────────────────────────
  async createSession(s: {
    account_id: string;
    product: string | null;
    refresh_hash: string;
    mfa_at: Date | null;
    user_agent: string | null;
    ip: string | null;
    expires_at: Date;
  }): Promise<SessionRow> {
    return (
      await this.db.query<SessionRow>(
        `INSERT INTO zolexora_sessions (account_id, product, refresh_hash, mfa_at, user_agent, ip, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${SESSION_COLS}`,
        [s.account_id, s.product, s.refresh_hash, s.mfa_at, s.user_agent?.slice(0, 300) ?? null, s.ip, s.expires_at],
      )
    ).rows[0];
  }

  async getSession(id: string): Promise<SessionRow | null> {
    return (await this.db.query<SessionRow>(`SELECT ${SESSION_COLS} FROM zolexora_sessions WHERE id::text = $1`, [id])).rows[0] ?? null;
  }

  async isSessionActive(id: string): Promise<boolean> {
    return (
      await this.db.query(
        "SELECT 1 FROM zolexora_sessions WHERE id::text = $1 AND revoked_at IS NULL AND expires_at > now()",
        [id],
      )
    ).rows.length > 0;
  }

  async rotate(hash: string, nextHash: string, expiresAt: Date): Promise<{ session: SessionRow } | { reused: SessionRow } | null> {
    const r = await this.db.query<SessionRow>(
      `UPDATE zolexora_sessions SET prev_refresh_hash = refresh_hash, refresh_hash = $2,
         last_used_at = now(), expires_at = $3
       WHERE refresh_hash = $1 AND revoked_at IS NULL AND expires_at > now() RETURNING ${SESSION_COLS}`,
      [hash, nextHash, expiresAt],
    );
    if (r.rows[0]) return { session: r.rows[0] };
    const old = (
      await this.db.query<SessionRow>(`SELECT ${SESSION_COLS} FROM zolexora_sessions WHERE prev_refresh_hash = $1`, [hash])
    ).rows[0];
    return old ? { reused: old } : null;
  }

  async markMfa(sessionId: string): Promise<void> {
    await this.db.query("UPDATE zolexora_sessions SET mfa_at = now() WHERE id = $1", [sessionId]);
  }

  async revokeSession(id: string, reason: string, accountId?: string): Promise<boolean> {
    return (
      await this.db.query(
        `UPDATE zolexora_sessions SET revoked_at = now(), revoked_reason = $2
         WHERE id::text = $1 AND revoked_at IS NULL AND ($3::uuid IS NULL OR account_id = $3)`,
        [id, reason, accountId ?? null],
      )
    ).rowCount > 0;
  }

  async revokeAccountSessions(accountId: string, reason: string, keepId?: string): Promise<number> {
    return (
      await this.db.query(
        `UPDATE zolexora_sessions SET revoked_at = now(), revoked_reason = $2
         WHERE account_id = $1 AND revoked_at IS NULL AND ($3::uuid IS NULL OR id <> $3)`,
        [accountId, reason, keepId ?? null],
      )
    ).rowCount;
  }

  async revokeAccountProductSessions(accountId: string, product: string | null, reason: string, keepId?: string): Promise<number> {
    return (
      await this.db.query(
        `UPDATE zolexora_sessions SET revoked_at = now(), revoked_reason = $3
         WHERE account_id = $1 AND product IS NOT DISTINCT FROM $2 AND revoked_at IS NULL AND ($4::uuid IS NULL OR id <> $4)`,
        [accountId, product, reason, keepId ?? null],
      )
    ).rowCount;
  }

  async revokeOrgSessions(orgId: string, reason: string): Promise<number> {
    return (
      await this.db.query(
        `UPDATE zolexora_sessions s SET revoked_at = now(), revoked_reason = $2
         FROM zolexora_accounts a
         WHERE a.id = s.account_id AND (a.id = $1 OR a.parent_org_id = $1) AND s.revoked_at IS NULL`,
        [orgId, reason],
      )
    ).rowCount;
  }

  async listSessions(accountId: string): Promise<SessionRow[]> {
    return (
      await this.db.query<SessionRow>(
        `SELECT ${SESSION_COLS} FROM zolexora_sessions
         WHERE account_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC`,
        [accountId],
      )
    ).rows;
  }

  // ── OAuth PKCE Codes ──────────────────────────────────────────────────────
  async createOAuthCode(c: {
    code_hash: string;
    account_id: string;
    parent_session_id: string | null;
    product: string;
    redirect_uri: string;
    code_challenge: string;
    mfa_at: Date | null;
    expires_at: Date;
  }): Promise<OAuthCodeRow> {
    return (
      await this.db.query<OAuthCodeRow>(
        `INSERT INTO zolexora_oauth_codes
           (code_hash, account_id, parent_session_id, product, redirect_uri, code_challenge, mfa_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, code_hash, account_id, parent_session_id, product, redirect_uri, code_challenge, mfa_at, expires_at, consumed_at`,
        [c.code_hash, c.account_id, c.parent_session_id, c.product, c.redirect_uri, c.code_challenge, c.mfa_at, c.expires_at],
      )
    ).rows[0];
  }

  async consumeOAuthCode(codeHash: string): Promise<OAuthCodeRow | null> {
    return (
      await this.db.query<OAuthCodeRow>(
        `UPDATE zolexora_oauth_codes SET consumed_at = now()
         WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > now()
         RETURNING id, code_hash, account_id, parent_session_id, product, redirect_uri, code_challenge, mfa_at, expires_at, consumed_at`,
        [codeHash],
      )
    ).rows[0] ?? null;
  }

  async createAdminOAuthCode(c: Omit<AdminOAuthCodeRow, "consumed_at">): Promise<void> {
    // Codes are short-lived and single-use. Prune expired rows on issuance so
    // repeated sign-ins do not grow the authorization table indefinitely.
    await this.db.query("DELETE FROM zolexora_admin_oauth_codes WHERE expires_at <= now()");
    await this.db.query(
      `INSERT INTO zolexora_admin_oauth_codes
         (code_hash, admin_id, parent_token_jti, parent_token_iat, parent_token_iat_ms,
          product, redirect_uri, code_challenge, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [c.code_hash, c.admin_id, c.parent_token_jti, c.parent_token_iat, c.parent_token_iat_ms,
        c.product, c.redirect_uri, c.code_challenge, c.expires_at],
    );
  }

  /** Consume only when the PKCE verifier and exact callback URI match, so invalid attempts cannot burn a code. */
  async consumeAdminOAuthCode(codeHash: string, redirectUri: string, codeChallenge: string): Promise<AdminOAuthCodeRow | null> {
    return (
      await this.db.query<AdminOAuthCodeRow>(
        `UPDATE zolexora_admin_oauth_codes SET consumed_at = now()
         WHERE code_hash = $1 AND redirect_uri = $2 AND code_challenge = $3
           AND consumed_at IS NULL AND expires_at > now()
         RETURNING code_hash, admin_id, parent_token_jti, parent_token_iat, parent_token_iat_ms,
                   product, redirect_uri, code_challenge, expires_at, consumed_at`,
        [codeHash, redirectUri, codeChallenge],
      )
    ).rows[0] ?? null;
  }

  // ── Login lockout (shared across replicas) ────────────────────────────────
  async failuresSince(key: string, since: Date): Promise<{ count: number; last: Date | null }> {
    const r = await this.db.query<{ count: number; last: Date | null }>(
      `SELECT count(*)::int AS count, max(at) AS last FROM zolexora_login_attempts
       WHERE key = $1 AND NOT success AND at > $2
         AND at > COALESCE((SELECT max(at) FROM zolexora_login_attempts WHERE key = $1 AND success), '-infinity')`,
      [key, since],
    );
    return r.rows[0];
  }

  async recordAttempt(keys: string[], success: boolean, ip: string | null): Promise<void> {
    for (const key of keys) {
      await this.db.query("INSERT INTO zolexora_login_attempts (key, success, ip) VALUES ($1, $2, $3)", [key, success, ip]);
    }
  }

  async loginHistory(accountId: string, limit = 20) {
    return (
      await this.db.query<{ success: boolean; ip: string | null; at: Date }>(
        "SELECT success, ip, at FROM zolexora_login_attempts WHERE key = $1 ORDER BY at DESC LIMIT $2",
        [`account:${accountId}`, limit],
      )
    ).rows;
  }

  // ── MFA ───────────────────────────────────────────────────────────────────
  async getFactor(accountId: string): Promise<MfaFactorRow | null> {
    return (
      await this.db.query<MfaFactorRow>(
        "SELECT id, account_id, secret_encrypted, confirmed_at, last_used_step::text FROM zolexora_mfa_factors WHERE account_id = $1",
        [accountId],
      )
    ).rows[0] ?? null;
  }

  async startFactor(accountId: string, secretEncrypted: string): Promise<void> {
    await this.db.query(
      `INSERT INTO zolexora_mfa_factors (account_id, secret_encrypted) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET secret_encrypted = EXCLUDED.secret_encrypted, confirmed_at = NULL, last_used_step = NULL
       WHERE zolexora_mfa_factors.confirmed_at IS NULL`,
      [accountId, secretEncrypted],
    );
  }

  async useStep(factorId: string, step: number, confirm: boolean): Promise<boolean> {
    return (
      await this.db.query(
        `UPDATE zolexora_mfa_factors
         SET last_used_step = $2, confirmed_at = CASE WHEN $3 THEN COALESCE(confirmed_at, now()) ELSE confirmed_at END
         WHERE id = $1 AND (last_used_step IS NULL OR last_used_step < $2)`,
        [factorId, step, confirm],
      )
    ).rowCount > 0;
  }

  async deleteFactor(accountId: string): Promise<boolean> {
    return (await this.db.query("DELETE FROM zolexora_mfa_factors WHERE account_id = $1", [accountId])).rowCount > 0;
  }
}
