"""Merge client/vendor profiles and generalize settlement statements."""
import re
from alembic import op


revision = "i10000000077"
down_revision = "i10000000076"
branch_labels = None
depends_on = None


def _execute_script(script: str) -> None:
    """Execute multi-statement SQL safely with asyncpg."""
    statements = []
    start = 0
    i = 0
    quote = None
    dollar_tag = None
    while i < len(script):
        if dollar_tag:
            if script.startswith(dollar_tag, i):
                i += len(dollar_tag)
                dollar_tag = None
                continue
        elif quote:
            if script[i] == quote:
                if quote == "'" and i + 1 < len(script) and script[i + 1] == "'":
                    i += 2
                    continue
                quote = None
        elif script[i] in ("'", '"'):
            quote = script[i]
        elif script[i] == "$":
            match = re.match(r"\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$", script[i:])
            if match:
                dollar_tag = match.group(0)
                i += len(dollar_tag)
                continue
        elif script[i] == ";":
            statement = script[start:i].strip()
            if statement:
                statements.append(statement)
            start = i + 1
        i += 1
    statement = script[start:].strip()
    if statement:
        statements.append(statement)
    for statement in statements:
        op.execute(statement)


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    _execute_script(
        """
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM public.client_party_profiles c
                JOIN public.vendor_party_profiles v USING (id)
                WHERE c.organisation_id <> v.organisation_id
                   OR (c.zolexora_id IS NOT NULL AND v.zolexora_id IS NOT NULL AND lower(btrim(c.zolexora_id)) <> lower(btrim(v.zolexora_id)))
                   OR (c.gstin IS NOT NULL AND v.gstin IS NOT NULL AND upper(btrim(c.gstin)) <> upper(btrim(v.gstin)))
                   OR (c.pan IS NOT NULL AND v.pan IS NOT NULL AND upper(btrim(c.pan)) <> upper(btrim(v.pan)))
            ) THEN
                RAISE EXCEPTION 'Party profile merge blocked: shared IDs have conflicting organisation or identity values';
            END IF;
        END $$;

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
            credit_limit numeric,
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
            created_at timestamptz NOT NULL,
            updated_at timestamptz NOT NULL,
            CONSTRAINT ck_party_profiles_has_role CHECK (is_client OR is_vendor),
            CONSTRAINT uq_party_profiles_id_organisation_id UNIQUE (id, organisation_id),
            CONSTRAINT fk_party_profiles_party_org
                FOREIGN KEY (id, organisation_id) REFERENCES public.parties(id, organisation_id) ON DELETE CASCADE
        );

        INSERT INTO public.party_profiles (
            id, organisation_id, is_client, is_vendor, client_code, vendor_code, zolexora_id,
            gstin, pan, payment_terms_days, credit_limit, client_status, is_zolexora_user,
            zolexora_org_id, vendor_type, bank_account_name, bank_account_number, bank_ifsc,
            bank_name, vendor_status, client_notes, vendor_notes, created_at, updated_at
        )
        SELECT COALESCE(c.id, v.id), COALESCE(c.organisation_id, v.organisation_id),
               c.id IS NOT NULL, v.id IS NOT NULL, c.client_code, v.vendor_code,
               COALESCE(c.zolexora_id, v.zolexora_id), COALESCE(c.gstin, v.gstin), COALESCE(c.pan, v.pan),
               c.payment_terms_days, c.credit_limit, c.status, c.is_zolexora_user, c.zolexora_org_id,
               v.vendor_type, v.bank_account_name, v.bank_account_number, v.bank_ifsc, v.bank_name,
               v.status, c.notes, v.notes,
               LEAST(COALESCE(c.created_at, v.created_at), COALESCE(v.created_at, c.created_at)),
               GREATEST(COALESCE(c.updated_at, v.updated_at), COALESCE(v.updated_at, c.updated_at))
        FROM public.client_party_profiles c
        FULL OUTER JOIN public.vendor_party_profiles v ON v.id = c.id;

        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM public.party_profiles
                WHERE zolexora_id IS NOT NULL AND btrim(zolexora_id) <> ''
                GROUP BY organisation_id, lower(btrim(zolexora_id)) HAVING count(*) > 1
            ) OR EXISTS (
                SELECT 1 FROM public.party_profiles
                WHERE gstin IS NOT NULL AND btrim(gstin) <> ''
                GROUP BY organisation_id, upper(btrim(gstin)) HAVING count(*) > 1
            ) OR EXISTS (
                SELECT 1 FROM public.party_profiles
                WHERE pan IS NOT NULL AND btrim(pan) <> ''
                GROUP BY organisation_id, upper(btrim(pan)) HAVING count(*) > 1
            ) THEN
                RAISE EXCEPTION 'Party profile merge blocked: duplicate identity values exist across different Parties';
            END IF;
        END $$;

        CREATE INDEX ix_party_profiles_organisation_id ON public.party_profiles (organisation_id);
        CREATE INDEX ix_party_profiles_client_status_created
            ON public.party_profiles (organisation_id, client_status, created_at DESC) WHERE is_client;
        CREATE INDEX ix_party_profiles_vendor_status_created
            ON public.party_profiles (organisation_id, vendor_status, created_at DESC) WHERE is_vendor;
        CREATE UNIQUE INDEX uq_party_profiles_client_code
            ON public.party_profiles (organisation_id, client_code) WHERE is_client AND client_code IS NOT NULL;
        CREATE UNIQUE INDEX uq_party_profiles_vendor_code
            ON public.party_profiles (organisation_id, vendor_code) WHERE is_vendor AND vendor_code IS NOT NULL;
        CREATE UNIQUE INDEX uq_party_profiles_zolexora_id
            ON public.party_profiles (organisation_id, lower(btrim(zolexora_id)))
            WHERE zolexora_id IS NOT NULL AND btrim(zolexora_id) <> '';
        CREATE UNIQUE INDEX uq_party_profiles_gstin
            ON public.party_profiles (organisation_id, upper(btrim(gstin)))
            WHERE gstin IS NOT NULL AND btrim(gstin) <> '';
        CREATE UNIQUE INDEX uq_party_profiles_pan
            ON public.party_profiles (organisation_id, upper(btrim(pan)))
            WHERE pan IS NOT NULL AND btrim(pan) <> '';

        ALTER TABLE public.party_profiles ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.party_profiles FORCE ROW LEVEL SECURITY;
        CREATE POLICY party_profiles_tenant_policy ON public.party_profiles FOR ALL
            USING ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))
            WITH CHECK ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()));
        """
    )

    # Every client/vendor dependent FK now points to the shared Party profile.
    _execute_script(
        """
        DO $$
        DECLARE fk record; new_definition text;
        BEGIN
            FOR fk IN
                SELECT c.conrelid::regclass AS table_name, c.conname, c.confrelid,
                       pg_get_constraintdef(c.oid) AS definition
                FROM pg_constraint c
                WHERE c.contype = 'f'
                  AND c.confrelid IN ('public.client_party_profiles'::regclass, 'public.vendor_party_profiles'::regclass)
            LOOP
                new_definition := replace(fk.definition, 'REFERENCES client_party_profiles(', 'REFERENCES party_profiles(');
                new_definition := replace(new_definition, 'REFERENCES vendor_party_profiles(', 'REFERENCES party_profiles(');
                EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.table_name, fk.conname);
                EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', fk.table_name, fk.conname, new_definition);
            END LOOP;
        END $$;
        """
    )

    _execute_script(
        """
        CREATE OR REPLACE VIEW public.clients WITH (security_invoker = true) AS
        SELECT p.id, p.organisation_id, p.name, p.contact_person, p.email, p.phone,
               p.billing_address, pp.gstin, pp.pan, pp.payment_terms_days, pp.credit_limit,
               pp.client_status AS status, pp.client_code, pp.is_zolexora_user, pp.zolexora_org_id,
               pp.zolexora_id, pp.client_notes AS notes, pp.created_at, pp.updated_at
        FROM public.parties p JOIN public.party_profiles pp ON pp.id = p.id AND pp.organisation_id = p.organisation_id
        WHERE pp.is_client;

        CREATE OR REPLACE VIEW public.vendors WITH (security_invoker = true) AS
        SELECT p.id, p.organisation_id, p.name, pp.vendor_type, p.contact_person, p.email, p.phone,
               p.address, pp.gstin, pp.pan, pp.bank_account_name, pp.bank_account_number,
               pp.bank_ifsc, pp.bank_name, pp.vendor_status AS status, pp.vendor_notes AS notes,
               pp.vendor_code, pp.zolexora_id, pp.created_at, pp.updated_at
        FROM public.parties p JOIN public.party_profiles pp ON pp.id = p.id AND pp.organisation_id = p.organisation_id
        WHERE pp.is_vendor;
        """
    )

    op.execute(_client_trigger_sql())
    op.execute(_vendor_trigger_sql())
    op.execute("DROP TABLE public.client_party_profiles")
    op.execute("DROP TABLE public.vendor_party_profiles")

    op.execute("ALTER TABLE public.vendor_settlement_statements RENAME TO party_settlement_statements")
    op.alter_column("party_settlement_statements", "vendor_id", new_column_name="party_id")
    for old, new in (
        ("pk_vendor_settlement_statements", "pk_party_settlement_statements"),
        ("fk_vendor_settlement_statements_organisation_id_organisations", "fk_party_settlement_statements_organisation_id_organisations"),
        ("fk_vendor_settlement_statements_vendor_id_vendors", "fk_party_settlement_statements_party_id_party_profiles"),
        ("uq_vendor_settlement_num", "uq_party_settlement_num"),
    ):
        op.execute(f'ALTER TABLE public.party_settlement_statements RENAME CONSTRAINT "{old}" TO "{new}"')
    for old, new in (
        ("ix_vendor_settlement_statements_organisation_id", "ix_party_settlement_statements_organisation_id"),
        ("ix_vendor_settlement_statements_statement_number", "ix_party_settlement_statements_statement_number"),
        ("ix_vendor_settlement_statements_vendor_id", "ix_party_settlement_statements_party_id"),
    ):
        op.execute(f'ALTER INDEX IF EXISTS public."{old}" RENAME TO "{new}"')


def _client_trigger_sql() -> str:
    return """
    CREATE OR REPLACE FUNCTION public.clients_view_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER AS $$
    DECLARE matched_id uuid; match_count integer;
    BEGIN
        IF TG_OP = 'DELETE' THEN
            IF EXISTS (SELECT 1 FROM public.party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id AND is_vendor) THEN
                UPDATE public.party_profiles SET is_client = false, updated_at = now()
                WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            ELSE
                DELETE FROM public.party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
                DELETE FROM public.parties WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            END IF;
            RETURN OLD;
        END IF;

        IF TG_OP = 'INSERT' THEN
            SELECT count(DISTINCT pp.id), (array_agg(DISTINCT pp.id ORDER BY pp.id))[1]
            INTO match_count, matched_id FROM public.party_profiles pp
            WHERE pp.organisation_id = NEW.organisation_id AND pp.is_vendor
              AND ((NEW.gstin IS NOT NULL AND btrim(NEW.gstin) <> '' AND upper(btrim(pp.gstin)) = upper(btrim(NEW.gstin)))
                OR (NEW.pan IS NOT NULL AND btrim(NEW.pan) <> '' AND upper(btrim(pp.pan)) = upper(btrim(NEW.pan)))
                OR (NEW.zolexora_id IS NOT NULL AND btrim(NEW.zolexora_id) <> '' AND lower(btrim(pp.zolexora_id)) = lower(btrim(NEW.zolexora_id))));
            IF match_count > 1 THEN RAISE EXCEPTION 'Party match is ambiguous; reconcile vendor identities first'; END IF;
            NEW.id := COALESCE(matched_id, NEW.id, gen_random_uuid());
            NEW.created_at := COALESCE(NEW.created_at, now());
            NEW.updated_at := COALESCE(NEW.updated_at, now());
            INSERT INTO public.parties (id, organisation_id, name, contact_person, email, phone, billing_address, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, NEW.name, NEW.contact_person, NEW.email, NEW.phone, NEW.billing_address, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, contact_person=COALESCE(EXCLUDED.contact_person,parties.contact_person),
                email=COALESCE(EXCLUDED.email,parties.email), phone=COALESCE(EXCLUDED.phone,parties.phone),
                billing_address=COALESCE(EXCLUDED.billing_address,parties.billing_address), updated_at=EXCLUDED.updated_at;
            INSERT INTO public.party_profiles (id, organisation_id, is_client, client_code, zolexora_id, gstin, pan,
                payment_terms_days, credit_limit, client_status, is_zolexora_user, zolexora_org_id, client_notes, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, true, NEW.client_code, NEW.zolexora_id, NEW.gstin, NEW.pan,
                COALESCE(NEW.payment_terms_days,30), COALESCE(NEW.credit_limit,0), COALESCE(NEW.status,'ACTIVE'),
                COALESCE(NEW.is_zolexora_user,false), NEW.zolexora_org_id, NEW.notes, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET is_client=true, client_code=EXCLUDED.client_code,
                zolexora_id=COALESCE(EXCLUDED.zolexora_id,party_profiles.zolexora_id),
                gstin=COALESCE(EXCLUDED.gstin,party_profiles.gstin), pan=COALESCE(EXCLUDED.pan,party_profiles.pan),
                payment_terms_days=EXCLUDED.payment_terms_days, credit_limit=EXCLUDED.credit_limit,
                client_status=EXCLUDED.client_status, is_zolexora_user=EXCLUDED.is_zolexora_user,
                zolexora_org_id=EXCLUDED.zolexora_org_id, client_notes=EXCLUDED.client_notes, updated_at=EXCLUDED.updated_at;
            RETURN NEW;
        END IF;

        UPDATE public.parties SET name=NEW.name, contact_person=NEW.contact_person, email=NEW.email,
            phone=NEW.phone, billing_address=NEW.billing_address, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id;
        UPDATE public.party_profiles SET client_code=NEW.client_code, zolexora_id=NEW.zolexora_id,
            gstin=NEW.gstin, pan=NEW.pan, payment_terms_days=NEW.payment_terms_days, credit_limit=NEW.credit_limit,
            client_status=NEW.status, is_zolexora_user=NEW.is_zolexora_user, zolexora_org_id=NEW.zolexora_org_id,
            client_notes=NEW.notes, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id AND is_client;
        RETURN NEW;
    END $$;
    """


def _vendor_trigger_sql() -> str:
    return """
    CREATE OR REPLACE FUNCTION public.vendors_view_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER AS $$
    DECLARE matched_id uuid; match_count integer;
    BEGIN
        IF TG_OP = 'DELETE' THEN
            IF EXISTS (SELECT 1 FROM public.party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id AND is_client) THEN
                UPDATE public.party_profiles SET is_vendor = false, updated_at = now()
                WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            ELSE
                DELETE FROM public.party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
                DELETE FROM public.parties WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            END IF;
            RETURN OLD;
        END IF;

        IF TG_OP = 'INSERT' THEN
            SELECT count(DISTINCT pp.id), (array_agg(DISTINCT pp.id ORDER BY pp.id))[1]
            INTO match_count, matched_id FROM public.party_profiles pp
            WHERE pp.organisation_id = NEW.organisation_id AND pp.is_client
              AND ((NEW.gstin IS NOT NULL AND btrim(NEW.gstin) <> '' AND upper(btrim(pp.gstin)) = upper(btrim(NEW.gstin)))
                OR (NEW.pan IS NOT NULL AND btrim(NEW.pan) <> '' AND upper(btrim(pp.pan)) = upper(btrim(NEW.pan)))
                OR (NEW.zolexora_id IS NOT NULL AND btrim(NEW.zolexora_id) <> '' AND lower(btrim(pp.zolexora_id)) = lower(btrim(NEW.zolexora_id))));
            IF match_count > 1 THEN RAISE EXCEPTION 'Party match is ambiguous; reconcile client identities first'; END IF;
            NEW.id := COALESCE(matched_id, NEW.id, gen_random_uuid());
            NEW.created_at := COALESCE(NEW.created_at, now());
            NEW.updated_at := COALESCE(NEW.updated_at, now());
            INSERT INTO public.parties (id, organisation_id, name, contact_person, email, phone, address, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, NEW.name, NEW.contact_person, NEW.email, NEW.phone, NEW.address, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, contact_person=COALESCE(EXCLUDED.contact_person,parties.contact_person),
                email=COALESCE(EXCLUDED.email,parties.email), phone=COALESCE(EXCLUDED.phone,parties.phone),
                address=COALESCE(EXCLUDED.address,parties.address), updated_at=EXCLUDED.updated_at;
            INSERT INTO public.party_profiles (id, organisation_id, is_vendor, vendor_code, zolexora_id, gstin, pan,
                vendor_type, bank_account_name, bank_account_number, bank_ifsc, bank_name, vendor_status, vendor_notes, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, true, NEW.vendor_code, NEW.zolexora_id, NEW.gstin, NEW.pan,
                NEW.vendor_type, NEW.bank_account_name, NEW.bank_account_number, NEW.bank_ifsc, NEW.bank_name,
                COALESCE(NEW.status,'ACTIVE'), NEW.notes, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET is_vendor=true, vendor_code=EXCLUDED.vendor_code,
                zolexora_id=COALESCE(EXCLUDED.zolexora_id,party_profiles.zolexora_id),
                gstin=COALESCE(EXCLUDED.gstin,party_profiles.gstin), pan=COALESCE(EXCLUDED.pan,party_profiles.pan),
                vendor_type=EXCLUDED.vendor_type, bank_account_name=EXCLUDED.bank_account_name,
                bank_account_number=EXCLUDED.bank_account_number, bank_ifsc=EXCLUDED.bank_ifsc,
                bank_name=EXCLUDED.bank_name, vendor_status=EXCLUDED.vendor_status,
                vendor_notes=EXCLUDED.vendor_notes, updated_at=EXCLUDED.updated_at;
            RETURN NEW;
        END IF;

        UPDATE public.parties SET name=NEW.name, contact_person=NEW.contact_person, email=NEW.email,
            phone=NEW.phone, address=NEW.address, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id;
        UPDATE public.party_profiles SET vendor_code=NEW.vendor_code, zolexora_id=NEW.zolexora_id,
            gstin=NEW.gstin, pan=NEW.pan, vendor_type=NEW.vendor_type, bank_account_name=NEW.bank_account_name,
            bank_account_number=NEW.bank_account_number, bank_ifsc=NEW.bank_ifsc, bank_name=NEW.bank_name,
            vendor_status=NEW.status, vendor_notes=NEW.notes, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id AND is_vendor;
        RETURN NEW;
    END $$;
    """


def downgrade() -> None:
    raise RuntimeError("Party profile merge downgrade requires reconstructing role-specific profile tables")
