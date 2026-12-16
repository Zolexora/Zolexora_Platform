import { CONSTANTS } from "../config/constants.js";
import { AppError } from "../plugins/error-handler.js";
import { AccountRecord, IAuthRepository } from "../repositories/types.js";
import { computeAccess, MFA_SENSITIVE, scopeToProduct } from "../rbac/engine.js";
import { COMMON_PERMISSIONS, ORG_PERMISSIONS, PRODUCT_KEY_RE } from "../rbac/permissions.js";
import { CatalogStore } from "../stores/catalog.store.js";
import { SecurityStore, SessionRow } from "../stores/security.store.js";
import { OrgRow, TeamStore } from "../stores/team.store.js";
import { CipherService } from "./cipher.service.js";
import { TokenService } from "./token.service.js";

const { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS } = CONSTANTS.BUSINESS;

export const disabled = () =>
  new AppError({ statusCode: 403, code: "AUTH_ACCOUNT_DISABLED", message: "Your account or organisation is not active." });

export const scopeForbidden = (productScope: string) =>
  new AppError({
    statusCode: 403,
    code: "AUTH_PRODUCT_SCOPE_FORBIDDEN",
    message: `This member account is restricted to "${productScope}" only.`,
  });

const badRefresh = (code: string, message: string) => new AppError({ statusCode: 401, code, message });

export interface ClientInfo {
  userAgent: string | null;
  ip: string | null;
}

/** Normalizes a product key and returns it only when that product is registered. */
export function normalizeProductKey(raw: unknown, known?: Record<string, string>): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const k = raw.trim().toLowerCase().replace(/^zolexora-/, "").replace(/-/g, "_");
  if (!PRODUCT_KEY_RE.test(k)) return null;
  if (known && k !== "myaccount" && !(k in known)) return null;
  return k;
}

export interface AccountAccessContext {
  account: AccountRecord;
  org: OrgRow | null;
  isOwner: boolean;
  orgRoleKey: string | null;
  permissions: Set<string>;
  mfaSetupRequired: boolean;
  explain: Record<string, string[]>;
}

/**
 * Unified ES256 access + rotating refresh sessions for ALL Track 1 accounts:
 * 'user' | 'organisation' | 'member'.
 */
export class AccountSessionService {
  constructor(
    private readonly repo: IAuthRepository,
    private readonly team: TeamStore,
    private readonly security: SecurityStore,
    private readonly catalog: CatalogStore,
    private readonly tokens: TokenService,
    private readonly cipher: CipherService,
    private readonly productKeys: Record<string, string>,
  ) {}

  /** Computes effective RBAC + org context from live DB state for any account. */
  async resolveAccess(accountId: string, requestedProduct: string | null, hasMfa = false): Promise<AccountAccessContext | null> {
    const account = await this.repo.getAccountById(accountId);
    if (!account) return null;

    if (account.account_type === "user") {
      return {
        account,
        org: null,
        isOwner: false,
        orgRoleKey: null,
        permissions: new Set(),
        mfaSetupRequired: false,
        explain: {},
      };
    }

    if (account.account_type === "organisation") {
      const org = await this.team.getOrgById(account.id);
      if (!org) return null;
      const catalog = await this.catalog.liveKeys();
      const all = new Set<string>([...Object.keys(ORG_PERMISSIONS), ...Object.keys(COMMON_PERMISSIONS), ...catalog]);
      const explain = Object.fromEntries([...all].map((p) => [p, ["owner"]]));
      const mfaEnrolled = Boolean((await this.security.getFactor(account.id))?.confirmed_at);
      let mfaSetupRequired = false;
      if (org.mfa_policy === "required" && !mfaEnrolled) {
        for (const p of MFA_SENSITIVE) {
          all.delete(p);
          mfaSetupRequired = true;
        }
      } else if (org.mfa_policy === "required" && !hasMfa) {
        for (const p of MFA_SENSITIVE) all.delete(p);
      }
      return {
        account,
        org,
        isOwner: true,
        orgRoleKey: "owner",
        permissions: all,
        mfaSetupRequired,
        explain,
      };
    }

    // account_type === 'member'
    if (!account.parent_org_id || !account.product_scope) return null;
    if (requestedProduct && account.product_scope !== "org" && requestedProduct !== account.product_scope && requestedProduct !== "myaccount") {
      throw scopeForbidden(account.product_scope);
    }
    const loaded = await this.team.loadAccessInput(account.id, await this.catalog.liveKeys());
    if (!loaded) return null;
    const access = computeAccess(loaded.input);
    if (loaded.org.mfa_policy === "required" && !hasMfa) {
      for (const p of MFA_SENSITIVE) access.permissions.delete(p);
    }
    return {
      account,
      org: loaded.org,
      isOwner: access.isOwner,
      orgRoleKey: access.orgRoleKey,
      permissions: access.permissions,
      mfaSetupRequired: access.mfaSetupRequired,
      explain: access.explain,
    };
  }

  /** Checks product_scope restriction before opening a session or issuing an OAuth code. */
  enforceScope(account: AccountRecord, targetProductRaw: unknown): string | null {
    const product = normalizeProductKey(targetProductRaw, this.productKeys);
    if (account.account_type === "member") {
      const reqProd = product ?? (typeof targetProductRaw === "string" ? targetProductRaw.trim().toLowerCase() : null);
      if (account.product_scope && account.product_scope !== "org") {
        if (reqProd && reqProd !== account.product_scope) {
          throw scopeForbidden(account.product_scope);
        }
        return account.product_scope;
      }
    }
    return product;
  }

  /**
   * Opens an ES256 + refresh token session.
   * - `supersede: "all"` (default on direct login): revokes all older sessions across devices.
   * - `supersede: "product"` (on OAuth PKCE code exchange): revokes only older sessions for this product,
   *   keeping the central `myaccount` SSO session active on the same device.
   */
  async open(
    accountId: string,
    targetProductRaw: string | null,
    opts: ClientInfo & { mfa: boolean; supersede?: "all" | "product" },
  ) {
    const rawAccount = await this.repo.getAccountById(accountId);
    if (!rawAccount || rawAccount.status !== "active") throw disabled();
    const product = this.enforceScope(rawAccount, targetProductRaw);
    const ctx = await this.resolveAccess(accountId, product, opts.mfa);
    if (!ctx) throw disabled();
    if (ctx.org && ctx.org.status !== "active") throw disabled();

    const refresh = CipherService.token();
    const session = await this.security.createSession({
      account_id: accountId,
      product,
      refresh_hash: this.cipher.hash(refresh),
      mfa_at: opts.mfa ? new Date() : null,
      user_agent: opts.userAgent,
      ip: opts.ip,
      expires_at: new Date(Date.now() + REFRESH_TTL_SECONDS * 1000),
    });

    if (opts.supersede === "product") {
      await this.security.revokeAccountProductSessions(accountId, product, "superseded_by_new_login", session.id);
    } else {
      await this.security.revokeAccountSessions(accountId, "superseded_by_new_login", session.id);
    }
    return this.issue(ctx, session, refresh);
  }

  async refresh(refreshToken: unknown) {
    if (typeof refreshToken !== "string" || refreshToken.length < 20 || refreshToken.length > 200) {
      throw badRefresh("AUTH_REFRESH_INVALID", "Refresh token is invalid or expired.");
    }
    const next = CipherService.token();
    const r = await this.security.rotate(
      this.cipher.hash(refreshToken),
      this.cipher.hash(next),
      new Date(Date.now() + REFRESH_TTL_SECONDS * 1000),
    );
    if (!r) throw badRefresh("AUTH_REFRESH_INVALID", "Refresh token is invalid or expired.");
    if ("reused" in r) {
      await this.security.revokeSession(r.reused.id, "refresh_token_reused");
      throw badRefresh("AUTH_REFRESH_REUSED", "This session was ended because its refresh token was used twice.");
    }
    const acc = await this.repo.getAccountById(r.session.account_id);
    if (!acc || acc.status !== "active") {
      await this.security.revokeSession(r.session.id, "access_removed");
      throw disabled();
    }
    const ctx = await this.resolveAccess(acc.id, r.session.product, !!r.session.mfa_at);
    if (!ctx || (ctx.org && ctx.org.status !== "active")) {
      await this.security.revokeSession(r.session.id, "access_removed");
      throw disabled();
    }
    return this.issue(ctx, r.session, next);
  }

  private issue(ctx: AccountAccessContext, session: SessionRow, refresh: string) {
    const { account, org } = ctx;
    const effectiveProduct = account.account_type === "member" ? account.product_scope : session.product;
    const permissions = scopeToProduct(ctx.permissions, effectiveProduct);
    const role = account.account_type === "user" ? "user" : ctx.orgRoleKey ?? "member";
    const claims = {
      account_type: account.account_type,
      zolexora_id: account.zolexora_id,
      display_name: account.display_name,
      org_id: org?.zolexora_org_id ?? undefined,
      org_uuid: org?.id ?? undefined,
      org_role: ctx.orgRoleKey ?? undefined,
      role,
      product: effectiveProduct ?? undefined,
      product_scope: account.product_scope ?? undefined,
      permissions,
      mfa: !!session.mfa_at,
      mfa_setup_required: ctx.mfaSetupRequired,
    };
    const access_token = this.tokens.signEs256(
      {
        ...claims,
        uid: account.id,
        type: "account",
        email: account.email ?? undefined,
        sid: session.id,
      },
      ACCESS_TTL_SECONDS,
    );

    const isConsumer =
      account.account_type === "user" ||
      (!!effectiveProduct && (CONSTANTS.PRODUCTS.CONSUMER as readonly string[]).includes(effectiveProduct));

    return {
      access_token,
      token_type: "Bearer" as const,
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refresh,
      session_id: session.id,
      claims,
      account: {
        uid: account.id,
        account_type: account.account_type,
        zolexora_id: account.zolexora_id,
        display_name: account.display_name,
        legal_name: account.legal_name,
        email: account.email,
        email_verified: account.email_verified,
        phone_number: account.phone_number,
        phone_verified: account.phone_verified,
        avatar_url: account.avatar_url,
        product_scope: account.product_scope,
      },
      org: org
        ? {
            id: org.id,
            zolexora_org_id: org.zolexora_org_id,
            name: org.name,
            legal_name: org.legal_name,
            role: ctx.orgRoleKey,
            business_kind: org.business_kind,
            status: org.status,
          }
        : null,
      routing: {
        user_type: account.account_type === "user" && isConsumer ? "consumer" : "workspace",
        redirect_route:
          account.account_type === "user"
            ? "/dashboard"
            : account.account_type === "organisation"
              ? "/sp/dashboard"
              : "/dashboard",
      },
    };
  }
}
