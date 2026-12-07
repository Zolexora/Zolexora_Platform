-- Apply once to the existing AUTH_DATABASE_URL database before enabling Admincore central sign-in.
-- Safe to re-run. Admin identities live in a separate database, so admin_id has no FK.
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
