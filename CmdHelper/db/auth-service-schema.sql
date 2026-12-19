-- ==============================================================================
-- ZOLEXORA PLATFORM — CENTRALIZED AUTH & IDENTITY SERVICE SCHEMA (v2 UNIFIED)
-- ==============================================================================
-- Service: Applications/AuthGuard/Authservice (Port 3081)
-- Target: PostgreSQL (Auth DB)
-- Architecture:
--   - Two tracks total:
--       1) Unified User Track (`zolexora_accounts` with account_type:
--          'user' | 'organisation' | 'member')
--       2) Platform Admin Track (`platform_admin_users` in ADMIN_DATABASE_URL)
--   - All accounts choose or receive a canonical handle: <userid>@zolexora.com
--   - 'member' accounts are strictly scoped to (parent_org_id, product_scope)
--   - Business KYC/KYB verification is optional post-login via myaccount.zolexora.com
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- Helper Functions
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ------------------------------------------------------------------------------
-- 1. Unified Accounts Table (`zolexora_accounts`)
-- ------------------------------------------------------------------------------
-- Stores Personal Users ('user'), Businesses ('organisation'), and Scoped
-- Employees / Drivers / Partners ('member') in a single canonical hierarchy.
CREATE TABLE IF NOT EXISTS public.zolexora_accounts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_type        TEXT NOT NULL CHECK (account_type IN ('user', 'organisation', 'member')),
    zolexora_id         TEXT UNIQUE NOT NULL,
    email               TEXT UNIQUE CHECK (email IS NULL OR email = lower(email)),
    phone_number        TEXT UNIQUE CHECK (phone_number IS NULL OR phone_number ~ '^\+[1-9][0-9]{7,14}$'),
    alt_phone           TEXT CHECK (alt_phone IS NULL OR alt_phone ~ '^\+[1-9][0-9]{7,14}$'),
    display_name        TEXT NOT NULL,
    legal_name          TEXT,
    trade_name          TEXT,
    firebase_uid        TEXT UNIQUE,
    password_hash       TEXT NOT NULL,
    parent_org_id       UUID REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    product_scope       TEXT CHECK (product_scope IS NULL OR product_scope ~ '^[a-z][a-z0-9_]{1,30}$'),
    avatar_url          TEXT,
    logo_url            TEXT,
    addresses           JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- Optional post-login business profile & compliance metadata (myaccount.zolexora.com)
    pan_holder_type     CHAR(1),
    business_kind       TEXT,
    pan_encrypted       TEXT,
    pan_last4           TEXT,
    pan_hash            TEXT,
    address             JSONB,
    activity_primary    TEXT,
    activity_others     JSONB NOT NULL DEFAULT '[]'::jsonb,
    official_activities JSONB NOT NULL DEFAULT '[]'::jsonb,
    mfa_policy          TEXT NOT NULL DEFAULT 'off' CHECK (mfa_policy IN ('off', 'optional', 'required')),
    status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deactivated', 'pending')),
    email_verified_at   TIMESTAMPTZ,
    phone_verified_at   TIMESTAMPTZ,
    created_by          UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_zolexora_accounts_zx_id_format
      CHECK (zolexora_id ~* '^[a-z0-9][a-z0-9._-]{1,48}[a-z0-9]@zolexora\.com$'),
    CONSTRAINT chk_accounts_contact
      CHECK (email IS NOT NULL OR phone_number IS NOT NULL),
    CONSTRAINT chk_accounts_member_scope
      CHECK (
        (account_type = 'member' AND parent_org_id IS NOT NULL AND product_scope IS NOT NULL AND firebase_uid IS NULL)
        OR
        (account_type IN ('user', 'organisation') AND parent_org_id IS NULL AND product_scope IS NULL)
      ),
    CONSTRAINT chk_accounts_business_kind
      CHECK (business_kind IS NULL OR business_kind IN
        ('individual', 'proprietor', 'company', 'llp', 'partnership', 'huf', 'trust', 'society', 'public_body'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zolexora_accounts_zx_id_lower
    ON public.zolexora_accounts(lower(zolexora_id));
CREATE UNIQUE INDEX IF NOT EXISTS uq_accounts_org_pan_non_person
    ON public.zolexora_accounts(pan_hash)
    WHERE account_type = 'organisation' AND pan_holder_type <> 'P' AND status <> 'deactivated';
CREATE INDEX IF NOT EXISTS idx_zolexora_accounts_type ON public.zolexora_accounts(account_type);
CREATE INDEX IF NOT EXISTS idx_zolexora_accounts_parent_org ON public.zolexora_accounts(parent_org_id) WHERE parent_org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_zolexora_accounts_status ON public.zolexora_accounts(status);

DROP TRIGGER IF EXISTS trg_zolexora_accounts_updated_at ON public.zolexora_accounts;
CREATE TRIGGER trg_zolexora_accounts_updated_at
    BEFORE UPDATE ON public.zolexora_accounts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------------------------
-- 2. RBAC: Roles, Permissions & Product Catalog
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.zolexora_roles (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    scope           TEXT NOT NULL CHECK (scope ~ '^[a-z][a-z0-9_]{1,30}$'), -- 'org' or a product key
    key             TEXT NOT NULL CHECK (key ~ '^[a-z0-9_]{2,40}$'),
    name            TEXT NOT NULL,
    built_in        BOOLEAN NOT NULL DEFAULT false,
    disabled        BOOLEAN NOT NULL DEFAULT false,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_roles_org_scope_key UNIQUE (organization_id, scope, key),
    CONSTRAINT chk_roles_builtin_scope CHECK (NOT built_in OR scope = 'org'),
    CONSTRAINT chk_roles_owner_enabled CHECK (NOT (built_in AND key = 'owner' AND disabled))
);

CREATE TABLE IF NOT EXISTS public.zolexora_role_permissions (
    role_id        UUID NOT NULL REFERENCES public.zolexora_roles(id) ON DELETE CASCADE,
    permission_key TEXT NOT NULL,
    effect         TEXT NOT NULL DEFAULT 'grant' CHECK (effect IN ('grant', 'block')),
    PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE IF NOT EXISTS public.zolexora_member_roles (
    member_id UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    scope     TEXT NOT NULL,
    role_id   UUID NOT NULL REFERENCES public.zolexora_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (member_id, scope)
);
CREATE INDEX IF NOT EXISTS idx_member_roles_role ON public.zolexora_member_roles(role_id);

CREATE TABLE IF NOT EXISTS public.zolexora_member_overrides (
    member_id      UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    permission_key TEXT NOT NULL,
    effect         TEXT NOT NULL CHECK (effect IN ('grant', 'block')),
    granted_by     UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (member_id, permission_key)
);

-- Seed built-in roles whenever an 'organisation' account is created.
CREATE OR REPLACE FUNCTION public.zolexora_create_builtin_roles()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.account_type = 'organisation' THEN
    INSERT INTO public.zolexora_roles (organization_id, scope, key, name, built_in)
    VALUES (NEW.id, 'org', 'owner', 'Owner', true),
           (NEW.id, 'org', 'admin', 'Admin', true),
           (NEW.id, 'org', 'manager', 'Manager', true),
           (NEW.id, 'org', 'member', 'Member', true)
    ON CONFLICT (organization_id, scope, key) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_zolexora_accounts_builtin_roles ON public.zolexora_accounts;
CREATE TRIGGER trg_zolexora_accounts_builtin_roles
    AFTER INSERT ON public.zolexora_accounts
    FOR EACH ROW EXECUTE FUNCTION public.zolexora_create_builtin_roles();

CREATE TABLE IF NOT EXISTS public.zolexora_permission_catalog (
    key         TEXT PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$'),
    product     TEXT NOT NULL,
    description TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_removal', 'retired')),
    version     INTEGER NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_catalog_own_prefix CHECK (split_part(key, ':', 1) = product),
    CONSTRAINT chk_catalog_reserved CHECK (product NOT IN ('org', 'common'))
);
CREATE INDEX IF NOT EXISTS idx_permission_catalog_product ON public.zolexora_permission_catalog(product);

CREATE TABLE IF NOT EXISTS public.zolexora_catalog_versions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product     TEXT NOT NULL,
    version     INTEGER NOT NULL,
    permissions JSONB NOT NULL,
    added       JSONB NOT NULL DEFAULT '[]'::jsonb,
    removed     JSONB NOT NULL DEFAULT '[]'::jsonb,
    status      TEXT NOT NULL CHECK (status IN ('applied', 'pending_approval', 'approved', 'rejected')),
    decided_by  TEXT,
    decided_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_catalog_versions UNIQUE (product, version)
);

-- ------------------------------------------------------------------------------
-- 3. Unified Sessions, OAuth PKCE Codes, MFA, Lockout & Revocations
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.zolexora_sessions (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id        UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    product           TEXT,
    refresh_hash      TEXT NOT NULL UNIQUE,
    prev_refresh_hash TEXT,
    mfa_at            TIMESTAMPTZ,
    user_agent        TEXT,
    ip                TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at        TIMESTAMPTZ NOT NULL,
    revoked_at        TIMESTAMPTZ,
    revoked_reason    TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_account ON public.zolexora_sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_sessions_prev_hash ON public.zolexora_sessions(prev_refresh_hash);

-- Short-lived PKCE authorization codes minted by myaccount.zolexora.com for product apps
CREATE TABLE IF NOT EXISTS public.zolexora_oauth_codes (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash         TEXT NOT NULL UNIQUE,
    account_id        UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    parent_session_id UUID REFERENCES public.zolexora_sessions(id) ON DELETE CASCADE,
    product           TEXT NOT NULL,
    redirect_uri      TEXT NOT NULL,
    code_challenge    TEXT NOT NULL,
    mfa_at            TIMESTAMPTZ,
    expires_at        TIMESTAMPTZ NOT NULL,
    consumed_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON public.zolexora_oauth_codes(expires_at);

-- Isolated platform-admin SSO codes for Admincore. Admin identities live in the separate admin database,
-- so this table deliberately stores the UUID without a cross-database foreign key.
CREATE TABLE IF NOT EXISTS public.zolexora_admin_oauth_codes (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash             TEXT NOT NULL UNIQUE,
    admin_id              UUID NOT NULL,
    parent_token_jti      TEXT NOT NULL,
    parent_token_iat      BIGINT NOT NULL,
    parent_token_iat_ms   DOUBLE PRECISION NOT NULL,
    product               TEXT NOT NULL CHECK (product = 'zolexora-admincore'),
    redirect_uri          TEXT NOT NULL,
    code_challenge        TEXT NOT NULL,
    expires_at            TIMESTAMPTZ NOT NULL,
    consumed_at           TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_oauth_codes_expires ON public.zolexora_admin_oauth_codes(expires_at);

CREATE TABLE IF NOT EXISTS public.zolexora_mfa_factors (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id       UUID NOT NULL UNIQUE REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    secret_encrypted TEXT NOT NULL,
    confirmed_at     TIMESTAMPTZ,
    last_used_step   BIGINT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.zolexora_login_attempts (
    id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    key     TEXT NOT NULL,
    success BOOLEAN NOT NULL,
    ip      TEXT,
    at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_key_at ON public.zolexora_login_attempts(key, at);

CREATE TABLE IF NOT EXISTS public.auth_revocations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    target_id       TEXT NOT NULL,
    revocation_type TEXT NOT NULL DEFAULT 'user_all_tokens'
                    CHECK (revocation_type IN ('user_all_tokens', 'single_token')),
    revoked_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason          TEXT,
    actor_id        TEXT,
    expires_at      TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '7 days'),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_revocations_target_revoked ON public.auth_revocations(target_id, revoked_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_revocations_expires_at ON public.auth_revocations(expires_at);

CREATE TABLE IF NOT EXISTS public.zolexora_auth_otps (
    email       TEXT NOT NULL CHECK (email = lower(email)),
    purpose     TEXT NOT NULL CHECK (purpose IN ('signup', 'reset', 'password_reset')),
    code_hash   TEXT NOT NULL,
    payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
    attempts    INTEGER NOT NULL DEFAULT 0,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (email, purpose)
);
CREATE INDEX IF NOT EXISTS idx_auth_otps_expires_at ON public.zolexora_auth_otps(expires_at);

CREATE TABLE IF NOT EXISTS public.zolexora_auth_audit_logs (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id    TEXT,
    action      TEXT NOT NULL,
    target_id   TEXT,
    details     JSONB,
    ip_address  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auth_audit_logs_actor ON public.zolexora_auth_audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_auth_audit_logs_created_at ON public.zolexora_auth_audit_logs(created_at);

-- ------------------------------------------------------------------------------
-- 4. Optional Post-Login KYC / KYB, Payouts & Private Document Storage
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.zolexora_activity_groups (
    key        TEXT PRIMARY KEY CHECK (key ~ '^[a-z0-9_]{2,40}$'),
    label      TEXT NOT NULL,
    hidden     BOOLEAN NOT NULL DEFAULT false,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.zolexora_activity_groups (key, label, sort_order) VALUES
  ('agriculture', 'Agriculture & Farming', 10), ('food_beverages', 'Food & Beverages', 20),
  ('textiles_apparel', 'Textiles & Apparel', 30), ('handicrafts', 'Handicrafts & Handloom', 40),
  ('retail', 'Retail', 50), ('wholesale_trading', 'Wholesale & Trading', 60), ('ecommerce', 'E-commerce', 70),
  ('manufacturing', 'Manufacturing', 80), ('construction_real_estate', 'Construction & Real Estate', 90),
  ('logistics_transport', 'Logistics & Transport', 100), ('automotive', 'Automotive', 110),
  ('electronics_hardware', 'Electronics & Hardware', 120), ('software_it', 'Software & IT Services', 130),
  ('professional_services', 'Professional Services', 140), ('finance_insurance', 'Finance & Insurance', 150),
  ('healthcare', 'Healthcare', 160), ('pharma', 'Pharma & Medical Supplies', 170), ('education', 'Education & Training', 180),
  ('hospitality_tourism', 'Hospitality & Tourism', 190), ('media_entertainment', 'Media & Entertainment', 200),
  ('energy_utilities', 'Energy & Utilities', 210), ('chemicals', 'Chemicals & Plastics', 220),
  ('beauty_wellness', 'Beauty & Wellness', 230), ('non_profit_social', 'Non-profit & Social', 240),
  ('government_public', 'Government & Public Services', 250), ('other', 'Other', 990)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.zolexora_kyc_documents (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id    TEXT UNIQUE NOT NULL,
    account_id     UUID REFERENCES public.zolexora_accounts(id) ON DELETE SET NULL,
    owner_id       TEXT NOT NULL,
    org_id         TEXT,
    document_type  TEXT NOT NULL DEFAULT 'id_document',
    storage_key    TEXT UNIQUE NOT NULL,
    file_size      INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
    mime_type      TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kyc_docs_owner_id ON public.zolexora_kyc_documents(owner_id);
CREATE INDEX IF NOT EXISTS idx_kyc_docs_org_id ON public.zolexora_kyc_documents(org_id);

CREATE TABLE IF NOT EXISTS public.zolexora_payout_accounts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('bank', 'upi')),
    holder_name     TEXT NOT NULL,
    value_encrypted TEXT NOT NULL,
    value_last4     TEXT NOT NULL,
    ifsc            TEXT CHECK (ifsc IS NULL OR ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
    is_primary      BOOLEAN NOT NULL DEFAULT false,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_payout_ifsc CHECK ((kind = 'bank') = (ifsc IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payout_accounts_primary
    ON public.zolexora_payout_accounts(organization_id) WHERE is_primary;

CREATE TABLE IF NOT EXISTS public.zolexora_verifications (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id        UUID NOT NULL REFERENCES public.zolexora_accounts(id) ON DELETE CASCADE,
    payout_account_id UUID REFERENCES public.zolexora_payout_accounts(id) ON DELETE CASCADE,
    check_type        TEXT NOT NULL CHECK (check_type IN ('identity', 'pan', 'gst', 'registration', 'authority', 'bank')),
    status            TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'rejected', 'needs_revision')),
    provider          TEXT NOT NULL,
    method            TEXT,
    provider_ref      TEXT,
    value_encrypted   TEXT,
    value_last4       TEXT,
    registered_name   TEXT,
    document_ids      JSONB NOT NULL DEFAULT '[]'::jsonb,
    details           JSONB NOT NULL DEFAULT '{}'::jsonb,
    reason            TEXT,
    submitted_by      TEXT,
    decided_by        TEXT,
    decided_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_verifications_payout CHECK (payout_account_id IS NULL OR check_type = 'bank'),
    CONSTRAINT uq_verifications_subject_check UNIQUE NULLS NOT DISTINCT (account_id, payout_account_id, check_type)
);
CREATE INDEX IF NOT EXISTS idx_verifications_status ON public.zolexora_verifications(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_verifications_account ON public.zolexora_verifications(account_id);

CREATE TABLE IF NOT EXISTS public.zolexora_verification_attempts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    verification_id UUID NOT NULL REFERENCES public.zolexora_verifications(id) ON DELETE CASCADE,
    provider        TEXT NOT NULL,
    method          TEXT,
    paid            BOOLEAN NOT NULL DEFAULT false,
    outcome         TEXT NOT NULL,
    registered_name TEXT,
    note            TEXT,
    actor_id        TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_verification_attempts_v ON public.zolexora_verification_attempts(verification_id, created_at);

CREATE TABLE IF NOT EXISTS public.zolexora_verification_document_types (
    key            TEXT PRIMARY KEY CHECK (key ~ '^[a-z0-9_]{2,40}$'),
    label          TEXT NOT NULL,
    check_type     TEXT NOT NULL CHECK (check_type IN ('identity', 'pan', 'gst', 'registration', 'authority')),
    business_kinds JSONB NOT NULL DEFAULT '[]'::jsonb,
    official_url   TEXT,
    verify_url     TEXT,
    instructions   TEXT NOT NULL,
    active         BOOLEAN NOT NULL DEFAULT true,
    sort_order     INTEGER NOT NULL DEFAULT 0,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.zolexora_verification_document_types
  (key, label, check_type, business_kinds, official_url, verify_url, instructions, sort_order) VALUES
  ('e_pan', 'e-PAN (PDF)', 'pan', '[]', 'https://www.incometax.gov.in', 'https://www.incometax.gov.in',
   'Go to incometax.gov.in -> Instant e-PAN -> Check Status / Download e-PAN and upload the downloaded PDF unchanged.', 10),
  ('e_pan_person', 'e-PAN of the person (PDF)', 'identity', '[]', 'https://www.incometax.gov.in', 'https://www.incometax.gov.in',
   'Download your own e-PAN PDF from incometax.gov.in and upload it unchanged.', 20),
  ('gst_reg06', 'GST registration certificate (REG-06)', 'gst', '[]', 'https://www.gst.gov.in', 'https://services.gst.gov.in/services/searchtp',
   'Log in at gst.gov.in -> Services -> User Services -> View/Download Certificates and upload the PDF unchanged.', 30),
  ('udyam', 'Udyam registration certificate', 'registration', '["proprietor"]', 'https://udyamregistration.gov.in', 'https://udyamregistration.gov.in',
   'Print the Udyam certificate from udyamregistration.gov.in to PDF and upload it.', 40),
  ('reg_gst_certificate', 'GST certificate (as business registration)', 'registration', '["proprietor"]', 'https://www.gst.gov.in', 'https://services.gst.gov.in/services/searchtp',
   'Download REG-06 from gst.gov.in and upload the PDF unchanged.', 50),
  ('shop_establishment', 'Shop & Establishment licence', 'registration', '["proprietor"]', NULL, NULL,
   'Upload the licence PDF from your state labour department portal.', 60),
  ('trade_licence', 'Trade licence', 'registration', '["proprietor"]', NULL, NULL,
   'Upload the trade licence issued by your municipal corporation or local body.', 70),
  ('fssai', 'FSSAI licence / registration', 'registration', '["proprietor"]', 'https://foscos.fssai.gov.in', 'https://foscos.fssai.gov.in',
   'Download the licence or registration certificate PDF from foscos.fssai.gov.in.', 80),
  ('incorporation_certificate', 'Certificate of incorporation (MCA)', 'registration', '["company", "llp"]', 'https://www.mca.gov.in', 'https://www.mca.gov.in',
   'Upload the certificate of incorporation issued by the Registrar of Companies (MCA).', 90),
  ('partnership_deed', 'Partnership deed', 'registration', '["partnership"]', NULL, NULL,
   'Upload the signed partnership deed (plus Registrar of Firms certificate if registered).', 100),
  ('huf_declaration', 'HUF declaration', 'registration', '["huf"]', NULL, NULL,
   'Upload the HUF declaration signed by the karta and adult members.', 110),
  ('trust_deed', 'Trust deed or registration certificate', 'registration', '["trust"]', NULL, NULL,
   'Upload the registered trust deed or registration certificate.', 120),
  ('society_certificate', 'Registration certificate (society / co-operative)', 'registration', '["society"]', NULL, NULL,
   'Upload the registration certificate issued by the Registrar of Societies or Co-operatives.', 130),
  ('board_resolution', 'Board resolution', 'authority', '["company"]', NULL, 'https://www.mca.gov.in',
   'Upload a board resolution authorising you to act for the company.', 140),
  ('authorisation_letter', 'Authorisation letter', 'authority', '["company", "llp", "partnership", "huf", "trust", "society", "public_body"]', NULL, NULL,
   'Upload a signed letter on letterhead naming you as authorised representative.', 150)
ON CONFLICT (key) DO NOTHING;

-- Attach updated_at triggers
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'zolexora_roles', 'zolexora_kyc_documents', 'zolexora_payout_accounts',
    'zolexora_verifications', 'zolexora_activity_groups',
    'zolexora_verification_document_types', 'zolexora_permission_catalog'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_updated_at ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%s_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()', t, t);
  END LOOP;
END $$;

-- A member account is valid only when it has an active organisation role.
-- Deferred checks allow account + role rows to be written in one transaction.
CREATE OR REPLACE FUNCTION public.assert_member_has_valid_org_role(member_account_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.zolexora_accounts member
    WHERE member.id = member_account_id AND member.account_type = 'member'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.zolexora_accounts member
    JOIN public.zolexora_member_roles assignment
      ON assignment.member_id = member.id AND assignment.scope = 'org'
    JOIN public.zolexora_roles role
      ON role.id = assignment.role_id
     AND role.organization_id = member.parent_org_id
     AND role.scope = 'org'
     AND NOT role.disabled
    WHERE member.id = member_account_id AND member.account_type = 'member'
  ) THEN
    RAISE EXCEPTION 'Every member account must have an active organisation role assignment'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_member_org_role_after_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE affected_member_id UUID;
BEGIN
  IF TG_TABLE_NAME = 'zolexora_accounts' THEN
    IF TG_OP <> 'DELETE' THEN
      PERFORM public.assert_member_has_valid_org_role(NEW.id);
    END IF;
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'zolexora_member_roles' THEN
    IF TG_OP = 'DELETE' THEN
      affected_member_id := OLD.member_id;
    ELSE
      affected_member_id := NEW.member_id;
    END IF;
    PERFORM public.assert_member_has_valid_org_role(affected_member_id);
    IF TG_OP = 'UPDATE' AND OLD.member_id IS DISTINCT FROM NEW.member_id THEN
      PERFORM public.assert_member_has_valid_org_role(OLD.member_id);
    END IF;
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'zolexora_roles' AND TG_OP <> 'DELETE' THEN
    FOR affected_member_id IN
      SELECT assignment.member_id
      FROM public.zolexora_member_roles assignment
      WHERE assignment.role_id = NEW.id AND assignment.scope = 'org'
    LOOP
      PERFORM public.assert_member_has_valid_org_role(affected_member_id);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_member_has_valid_org_role(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.check_member_org_role_after_change() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_member_org_role_required ON public.zolexora_accounts;
CREATE CONSTRAINT TRIGGER trg_member_org_role_required
AFTER INSERT OR UPDATE ON public.zolexora_accounts
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.check_member_org_role_after_change();

DROP TRIGGER IF EXISTS trg_member_roles_org_role_required ON public.zolexora_member_roles;
CREATE CONSTRAINT TRIGGER trg_member_roles_org_role_required
AFTER INSERT OR UPDATE OR DELETE ON public.zolexora_member_roles
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.check_member_org_role_after_change();

DROP TRIGGER IF EXISTS trg_roles_member_role_validity ON public.zolexora_roles;
CREATE CONSTRAINT TRIGGER trg_roles_member_role_validity
AFTER UPDATE ON public.zolexora_roles
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (
  OLD.disabled IS DISTINCT FROM NEW.disabled
  OR OLD.organization_id IS DISTINCT FROM NEW.organization_id
  OR OLD.scope IS DISTINCT FROM NEW.scope
)
EXECUTE FUNCTION public.check_member_org_role_after_change();
