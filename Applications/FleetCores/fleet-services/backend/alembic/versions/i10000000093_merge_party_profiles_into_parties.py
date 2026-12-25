"""Merge party_profiles into parties and repoint all inbound FKs to parties.

Revision ID: i10000000093
Revises: i10000000092
Create Date: 2026-12-25

Eliminates the 1:1 split between public.parties and public.party_profiles:
- Moves all 21 role/commercial/tax/bank columns from party_profiles onto parties.
- Recreates all CHECK constraints and partial/unique indexes on parties.
- Updates public.enforce_party_profile_role() to query public.parties.
- Repoints every inbound FK referencing public.party_profiles to public.parties
  (preserving constraint names and ON DELETE actions, including column-level SET NULL).
- Drops public.party_profiles (without CASCADE so Postgres confirms zero dangling FKs).
"""
from alembic import op

revision = "i10000000093"
down_revision = "i10000000092"
branch_labels = None
depends_on = None

_MERGED_COLS = (
    "is_client",
    "is_vendor",
    "is_self",
    "client_code",
    "vendor_code",
    "zolexora_id",
    "gstin",
    "pan",
    "payment_terms_days",
    "credit_limit",
    "client_status",
    "is_zolexora_user",
    "zolexora_org_id",
    "vendor_type",
    "bank_account_name",
    "bank_account_number",
    "bank_ifsc",
    "bank_name",
    "vendor_status",
    "client_notes",
    "vendor_notes",
)


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # 1. Add role/profile columns to parties.
    op.execute(
        """
        ALTER TABLE public.parties
            ADD COLUMN IF NOT EXISTS is_client boolean NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS is_vendor boolean NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS is_self boolean NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS client_code varchar(64),
            ADD COLUMN IF NOT EXISTS vendor_code varchar(64),
            ADD COLUMN IF NOT EXISTS zolexora_id varchar(64),
            ADD COLUMN IF NOT EXISTS gstin varchar(15),
            ADD COLUMN IF NOT EXISTS pan varchar(10),
            ADD COLUMN IF NOT EXISTS payment_terms_days integer,
            ADD COLUMN IF NOT EXISTS credit_limit numeric(12, 2),
            ADD COLUMN IF NOT EXISTS client_status public.client_status,
            ADD COLUMN IF NOT EXISTS is_zolexora_user boolean,
            ADD COLUMN IF NOT EXISTS zolexora_org_id varchar(64),
            ADD COLUMN IF NOT EXISTS vendor_type public.vendor_type,
            ADD COLUMN IF NOT EXISTS bank_account_name varchar(120),
            ADD COLUMN IF NOT EXISTS bank_account_number varchar(64),
            ADD COLUMN IF NOT EXISTS bank_ifsc varchar(20),
            ADD COLUMN IF NOT EXISTS bank_name varchar(120),
            ADD COLUMN IF NOT EXISTS vendor_status public.vendor_status,
            ADD COLUMN IF NOT EXISTS client_notes text,
            ADD COLUMN IF NOT EXISTS vendor_notes text;
        """
    )

    # 2. Backfill from party_profiles.
    cols_set = ", ".join(f"{c} = pp.{c}" for c in _MERGED_COLS)
    op.execute(
        f"""
        UPDATE public.parties p
        SET {cols_set}
        FROM public.party_profiles pp
        WHERE pp.id = p.id AND pp.organisation_id = p.organisation_id;
        """
    )

    # 3. Recreate constraints & indexes on parties.
    op.execute(
        """
        ALTER TABLE public.parties
            DROP CONSTRAINT IF EXISTS ck_parties_has_role,
            ADD CONSTRAINT ck_parties_has_role
                CHECK (is_client OR is_vendor OR is_self),
            DROP CONSTRAINT IF EXISTS ck_parties_self_matches_org,
            ADD CONSTRAINT ck_parties_self_matches_org
                CHECK (NOT is_self OR id = organisation_id),
            DROP CONSTRAINT IF EXISTS ck_parties_credit_limit_non_neg,
            ADD CONSTRAINT ck_parties_credit_limit_non_neg
                CHECK (credit_limit IS NULL OR credit_limit >= 0),
            DROP CONSTRAINT IF EXISTS ck_parties_payment_terms_non_neg,
            ADD CONSTRAINT ck_parties_payment_terms_non_neg
                CHECK (payment_terms_days IS NULL OR payment_terms_days >= 0);
        """
    )

    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_parties_client_status_created
            ON public.parties (organisation_id, client_status, created_at DESC) WHERE is_client;
        CREATE INDEX IF NOT EXISTS ix_parties_vendor_status_created
            ON public.parties (organisation_id, vendor_status, created_at DESC) WHERE is_vendor;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_self_org
            ON public.parties (organisation_id) WHERE is_self;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_client_code
            ON public.parties (organisation_id, upper(btrim(client_code)))
            WHERE is_client AND client_code IS NOT NULL AND btrim(client_code) <> '';
        CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_vendor_code
            ON public.parties (organisation_id, upper(btrim(vendor_code)))
            WHERE is_vendor AND vendor_code IS NOT NULL AND btrim(vendor_code) <> '';
        CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_zolexora_id
            ON public.parties (organisation_id, lower(btrim(zolexora_id)))
            WHERE zolexora_id IS NOT NULL AND btrim(zolexora_id) <> '';
        CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_gstin
            ON public.parties (organisation_id, upper(btrim(gstin)))
            WHERE gstin IS NOT NULL AND btrim(gstin) <> '';
        CREATE UNIQUE INDEX IF NOT EXISTS uq_parties_pan
            ON public.parties (organisation_id, upper(btrim(pan)))
            WHERE pan IS NOT NULL AND btrim(pan) <> '';
        """
    )

    # 4. Update enforce_party_profile_role() to read from public.parties.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_party_profile_role()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
        DECLARE
            target_party_id UUID;
            tenant_org_id UUID;
            has_client_role BOOLEAN;
            has_vendor_role BOOLEAN;
            has_self_role BOOLEAN;
        BEGIN
            target_party_id := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
            IF target_party_id IS NULL THEN
                RETURN NEW;
            END IF;
            tenant_org_id := (to_jsonb(NEW) ->> TG_ARGV[2])::uuid;
            SELECT profile.is_client, profile.is_vendor, profile.is_self
            INTO has_client_role, has_vendor_role, has_self_role
            FROM public.parties profile
            WHERE profile.id = target_party_id
              AND profile.organisation_id = tenant_org_id;
            IF NOT FOUND
               OR (TG_ARGV[1] = 'CLIENT' AND NOT has_client_role)
               OR (TG_ARGV[1] = 'VENDOR' AND NOT has_vendor_role)
               OR (TG_ARGV[1] = 'PARTY' AND NOT (has_client_role OR has_vendor_role OR has_self_role)) THEN
                RAISE EXCEPTION 'Party % has no % role in this organisation', target_party_id, TG_ARGV[1]
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $function$;
        """
    )

    # 5. Repoint every inbound FK from public.party_profiles to public.parties.
    op.execute(
        """
        DO $$
        DECLARE
            rec RECORD;
            new_def TEXT;
        BEGIN
            FOR rec IN
                SELECT
                    n.nspname AS schema_name,
                    cl.relname AS table_name,
                    con.conname AS constraint_name,
                    pg_get_constraintdef(con.oid) AS defn
                FROM pg_constraint con
                JOIN pg_class cl ON cl.oid = con.conrelid
                JOIN pg_namespace n ON n.oid = cl.relnamespace
                JOIN pg_class tgt ON tgt.oid = con.confrelid
                JOIN pg_namespace tn ON tn.oid = tgt.relnamespace
                WHERE con.contype = 'f'
                  AND tn.nspname = 'public'
                  AND tgt.relname = 'party_profiles'
            LOOP
                new_def := regexp_replace(rec.defn, 'REFERENCES (public\\.)?party_profiles\\(', 'REFERENCES public.parties(');
                EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', rec.schema_name, rec.table_name, rec.constraint_name);
                EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s', rec.schema_name, rec.table_name, rec.constraint_name, new_def);
            END LOOP;
        END
        $$;
        """
    )

    # 6. Drop party_profiles (no CASCADE — fails loudly if anything still references it).
    op.execute("DROP TABLE public.party_profiles;")


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # 1. Recreate party_profiles table, constraints, indexes, and RLS policy.
    op.execute(
        """
        CREATE TABLE public.party_profiles (
            id uuid PRIMARY KEY,
            organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
            is_client boolean NOT NULL DEFAULT false,
            is_vendor boolean NOT NULL DEFAULT false,
            client_code varchar(64),
            vendor_code varchar(64),
            zolexora_id varchar(64),
            gstin varchar(15),
            pan varchar(10),
            payment_terms_days integer,
            credit_limit numeric(12, 2),
            client_status public.client_status,
            is_zolexora_user boolean,
            zolexora_org_id varchar(64),
            vendor_type public.vendor_type,
            bank_account_name varchar(120),
            bank_account_number varchar(64),
            bank_ifsc varchar(20),
            bank_name varchar(120),
            vendor_status public.vendor_status,
            client_notes text,
            vendor_notes text,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            is_self boolean NOT NULL DEFAULT false,
            CONSTRAINT fk_party_profiles_party_org FOREIGN KEY (id, organisation_id) REFERENCES public.parties(id, organisation_id) ON DELETE CASCADE,
            CONSTRAINT uq_party_profiles_id_organisation_id UNIQUE (id, organisation_id),
            CONSTRAINT ck_party_profiles_has_role CHECK (is_client OR is_vendor OR is_self),
            CONSTRAINT ck_party_profiles_self_matches_org CHECK (NOT is_self OR id = organisation_id),
            CONSTRAINT ck_party_profiles_credit_limit_non_neg CHECK (credit_limit IS NULL OR credit_limit >= 0),
            CONSTRAINT ck_party_profiles_payment_terms_non_neg CHECK (payment_terms_days IS NULL OR payment_terms_days >= 0)
        );
        CREATE INDEX ix_party_profiles_organisation_id ON public.party_profiles (organisation_id);
        CREATE INDEX ix_party_profiles_client_status_created ON public.party_profiles (organisation_id, client_status, created_at DESC) WHERE is_client;
        CREATE INDEX ix_party_profiles_vendor_status_created ON public.party_profiles (organisation_id, vendor_status, created_at DESC) WHERE is_vendor;
        CREATE UNIQUE INDEX uq_party_profiles_self_org ON public.party_profiles (organisation_id) WHERE is_self;
        CREATE UNIQUE INDEX uq_party_profiles_client_code ON public.party_profiles (organisation_id, upper(btrim(client_code))) WHERE is_client AND client_code IS NOT NULL AND btrim(client_code) <> '';
        CREATE UNIQUE INDEX uq_party_profiles_vendor_code ON public.party_profiles (organisation_id, upper(btrim(vendor_code))) WHERE is_vendor AND vendor_code IS NOT NULL AND btrim(vendor_code) <> '';
        CREATE UNIQUE INDEX uq_party_profiles_zolexora_id ON public.party_profiles (organisation_id, lower(btrim(zolexora_id))) WHERE zolexora_id IS NOT NULL AND btrim(zolexora_id) <> '';
        CREATE UNIQUE INDEX uq_party_profiles_gstin ON public.party_profiles (organisation_id, upper(btrim(gstin))) WHERE gstin IS NOT NULL AND btrim(gstin) <> '';
        CREATE UNIQUE INDEX uq_party_profiles_pan ON public.party_profiles (organisation_id, upper(btrim(pan))) WHERE pan IS NOT NULL AND btrim(pan) <> '';
        ALTER TABLE public.party_profiles ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.party_profiles FORCE ROW LEVEL SECURITY;
        CREATE POLICY party_profiles_tenant_policy ON public.party_profiles
            FOR ALL USING ((SELECT is_app_bypass_rls()) OR organisation_id = (SELECT current_app_organisation_id()))
            WITH CHECK ((SELECT is_app_bypass_rls()) OR organisation_id = (SELECT current_app_organisation_id()));
        """
    )

    cols_list = ", ".join(("id", "organisation_id", *_MERGED_COLS, "created_at", "updated_at"))
    op.execute(
        f"INSERT INTO public.party_profiles ({cols_list}) SELECT {cols_list} FROM public.parties;"
    )

    # 2. Repoint non-party_locations/non-party_operating_units FKs back to party_profiles.
    op.execute(
        """
        DO $$
        DECLARE
            rec RECORD;
            new_def TEXT;
        BEGIN
            FOR rec IN
                SELECT
                    n.nspname AS schema_name,
                    cl.relname AS table_name,
                    con.conname AS constraint_name,
                    pg_get_constraintdef(con.oid) AS defn
                FROM pg_constraint con
                JOIN pg_class cl ON cl.oid = con.conrelid
                JOIN pg_namespace n ON n.oid = cl.relnamespace
                JOIN pg_class tgt ON tgt.oid = con.confrelid
                JOIN pg_namespace tn ON tn.oid = tgt.relnamespace
                WHERE con.contype = 'f'
                  AND tn.nspname = 'public'
                  AND tgt.relname = 'parties'
                  AND cl.relname NOT IN ('party_profiles', 'party_locations', 'party_operating_units')
            LOOP
                new_def := regexp_replace(rec.defn, 'REFERENCES (public\\.)?parties\\(', 'REFERENCES public.party_profiles(');
                EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', rec.schema_name, rec.table_name, rec.constraint_name);
                EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I %s', rec.schema_name, rec.table_name, rec.constraint_name, new_def);
            END LOOP;
        END
        $$;
        """
    )

    # 3. Restore enforce_party_profile_role() to query public.party_profiles.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_party_profile_role()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
        DECLARE
            target_party_id UUID;
            tenant_org_id UUID;
            has_client_role BOOLEAN;
            has_vendor_role BOOLEAN;
            has_self_role BOOLEAN;
        BEGIN
            target_party_id := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
            IF target_party_id IS NULL THEN
                RETURN NEW;
            END IF;
            tenant_org_id := (to_jsonb(NEW) ->> TG_ARGV[2])::uuid;
            SELECT profile.is_client, profile.is_vendor, profile.is_self
            INTO has_client_role, has_vendor_role, has_self_role
            FROM public.party_profiles profile
            WHERE profile.id = target_party_id
              AND profile.organisation_id = tenant_org_id;
            IF NOT FOUND
               OR (TG_ARGV[1] = 'CLIENT' AND NOT has_client_role)
               OR (TG_ARGV[1] = 'VENDOR' AND NOT has_vendor_role)
               OR (TG_ARGV[1] = 'PARTY' AND NOT (has_client_role OR has_vendor_role OR has_self_role)) THEN
                RAISE EXCEPTION 'Party % has no % role in this organisation', target_party_id, TG_ARGV[1]
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $function$;
        """
    )

    # 4. Drop merged columns, indexes, and constraints from parties.
    for idx in (
        "ix_parties_client_status_created",
        "ix_parties_vendor_status_created",
        "uq_parties_self_org",
        "uq_parties_client_code",
        "uq_parties_vendor_code",
        "uq_parties_zolexora_id",
        "uq_parties_gstin",
        "uq_parties_pan",
    ):
        op.execute(f"DROP INDEX IF EXISTS public.{idx};")

    drop_clauses = ", ".join(
        [
            "DROP CONSTRAINT IF EXISTS ck_parties_has_role",
            "DROP CONSTRAINT IF EXISTS ck_parties_self_matches_org",
            "DROP CONSTRAINT IF EXISTS ck_parties_credit_limit_non_neg",
            "DROP CONSTRAINT IF EXISTS ck_parties_payment_terms_non_neg",
            *[f"DROP COLUMN IF EXISTS {c}" for c in _MERGED_COLS],
        ]
    )
    op.execute(f"ALTER TABLE public.parties {drop_clauses};")
