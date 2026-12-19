"""Store client and vendor identities in a shared Party table.

Role-specific views keep existing FleetCores APIs compatible while client and
vendor profiles retain their separate rules and fields.
"""
from alembic import op
import re


def _execute_script(script: str) -> None:
    """Execute SQL scripts statement-by-statement for asyncpg compatibility."""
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
        elif script[i] in ("'", '\"'):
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
                op.execute(statement)
            start = i + 1
        i += 1
    statement = script[start:].strip()
    if statement:
        op.execute(statement)

revision = "i10000000071"
down_revision = "i10000000070"
branch_labels = None
depends_on = None


_CLIENT_PROFILE_FKS = (
    "billing_records", "bookings", "financial_adjustment_notes", "invoices",
    "payments", "rate_cards", "organisation_services", "client_locations",
    "client_operating_units",
)
_VENDOR_PROFILE_FKS = (
    "drivers", "financial_snapshots", "payables", "rate_card_rules",
    "vehicles", "vendor_settlement_statements",
)


def upgrade() -> None:
    _execute_script("SET LOCAL app.bypass_rls = 'on'")
    _execute_script(
        """
        CREATE TABLE public.parties (
            id uuid PRIMARY KEY,
            organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
            name varchar(160) NOT NULL,
            contact_person varchar(120),
            email varchar(160),
            phone varchar(32),
            address text,
            billing_address text,
            created_at timestamptz NOT NULL,
            updated_at timestamptz NOT NULL,
            CONSTRAINT uq_parties_id_organisation_id UNIQUE (id, organisation_id),
            CONSTRAINT ck_parties_name_length CHECK (length(trim(name)) BETWEEN 2 AND 160)
        );

        CREATE TABLE public.client_party_profiles (
            id uuid PRIMARY KEY,
            organisation_id uuid NOT NULL,
            client_code varchar(64),
            zolexora_id varchar(64),
            gstin varchar(15),
            pan varchar(10),
            payment_terms_days integer NOT NULL DEFAULT 30,
            credit_limit numeric NOT NULL DEFAULT 0,
            status public.client_status NOT NULL DEFAULT 'ACTIVE',
            is_zolexora_user boolean NOT NULL DEFAULT false,
            zolexora_org_id varchar(64),
            notes text,
            created_at timestamptz NOT NULL,
            updated_at timestamptz NOT NULL,
            CONSTRAINT fk_client_party_profiles_party_org
                FOREIGN KEY (id, organisation_id) REFERENCES public.parties(id, organisation_id) ON DELETE CASCADE,
            CONSTRAINT uq_client_party_profiles_id_org UNIQUE (id, organisation_id)
        );

        CREATE TABLE public.vendor_party_profiles (
            id uuid PRIMARY KEY,
            organisation_id uuid NOT NULL,
            vendor_code varchar(64),
            zolexora_id varchar(64),
            gstin varchar(15),
            pan varchar(10),
            vendor_type public.vendor_type NOT NULL,
            bank_account_name varchar(120),
            bank_account_number varchar(64),
            bank_ifsc varchar(20),
            bank_name varchar(120),
            status public.vendor_status NOT NULL DEFAULT 'ACTIVE',
            notes text,
            created_at timestamptz NOT NULL,
            updated_at timestamptz NOT NULL,
            CONSTRAINT fk_vendor_party_profiles_party_org
                FOREIGN KEY (id, organisation_id) REFERENCES public.parties(id, organisation_id) ON DELETE CASCADE,
            CONSTRAINT uq_vendor_party_profiles_id_org UNIQUE (id, organisation_id)
        );
        """
    )

    # Preserve IDs and all current role data. Shared IDs naturally become one Party
    # with both profiles; unrelated IDs remain separate rather than being guessed as duplicates.
    _execute_script(
        """
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM public.clients c JOIN public.vendors v USING (id)
                WHERE c.organisation_id <> v.organisation_id
            ) THEN
                RAISE EXCEPTION 'Party migration blocked: a client and vendor share an ID across organisations';
            END IF;
        END $$;

        INSERT INTO public.parties (
            id, organisation_id, name, contact_person, email, phone, billing_address,
            created_at, updated_at
        )
        SELECT id, organisation_id, name, contact_person, email, phone, billing_address,
               created_at, updated_at
        FROM public.clients
        ON CONFLICT (id) DO UPDATE SET
            name = COALESCE(NULLIF(public.parties.name, ''), EXCLUDED.name),
            contact_person = COALESCE(public.parties.contact_person, EXCLUDED.contact_person),
            email = COALESCE(public.parties.email, EXCLUDED.email),
            phone = COALESCE(public.parties.phone, EXCLUDED.phone),
            billing_address = COALESCE(public.parties.billing_address, EXCLUDED.billing_address),
            updated_at = GREATEST(public.parties.updated_at, EXCLUDED.updated_at);

        INSERT INTO public.parties (
            id, organisation_id, name, contact_person, email, phone, address,
            created_at, updated_at
        )
        SELECT id, organisation_id, name, contact_person, email, phone, address,
               created_at, updated_at
        FROM public.vendors
        ON CONFLICT (id) DO UPDATE SET
            name = COALESCE(NULLIF(public.parties.name, ''), EXCLUDED.name),
            contact_person = COALESCE(public.parties.contact_person, EXCLUDED.contact_person),
            email = COALESCE(public.parties.email, EXCLUDED.email),
            phone = COALESCE(public.parties.phone, EXCLUDED.phone),
            address = COALESCE(public.parties.address, EXCLUDED.address),
            updated_at = GREATEST(public.parties.updated_at, EXCLUDED.updated_at);

        INSERT INTO public.client_party_profiles (
            id, organisation_id, client_code, zolexora_id, gstin, pan, payment_terms_days,
            credit_limit, status, is_zolexora_user, zolexora_org_id, notes, created_at, updated_at
        )
        SELECT id, organisation_id, client_code, zolexora_id, gstin, pan, payment_terms_days,
               credit_limit, status, is_zolexora_user, zolexora_org_id, notes, created_at, updated_at
        FROM public.clients;

        INSERT INTO public.vendor_party_profiles (
            id, organisation_id, vendor_code, zolexora_id, gstin, pan, vendor_type,
            bank_account_name, bank_account_number, bank_ifsc, bank_name, status, notes,
            created_at, updated_at
        )
        SELECT id, organisation_id, vendor_code, zolexora_id, gstin, pan, vendor_type,
               bank_account_name, bank_account_number, bank_ifsc, bank_name, status, notes,
               created_at, updated_at
        FROM public.vendors;
        """
    )

    # Repoint every existing relationship to the role profile, preserving its delete action.
    _execute_script(
        """
        DO $$
        DECLARE fk record; new_definition text;
        BEGIN
            FOR fk IN
                SELECT c.oid, c.conrelid::regclass AS table_name, c.conname,
                       c.confrelid::regclass::text AS target_table,
                       pg_get_constraintdef(c.oid) AS definition
                FROM pg_constraint c
                WHERE c.contype = 'f'
                  AND c.confrelid IN ('public.clients'::regclass, 'public.vendors'::regclass)
            LOOP
                IF fk.target_table = 'clients' THEN
                    new_definition := replace(fk.definition, 'REFERENCES clients(', 'REFERENCES client_party_profiles(');
                ELSE
                    new_definition := replace(fk.definition, 'REFERENCES vendors(', 'REFERENCES vendor_party_profiles(');
                END IF;
                EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.table_name, fk.conname);
                EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', fk.table_name, fk.conname, new_definition);
            END LOOP;
        END $$;
        """
    )

    _execute_script("DROP TABLE public.clients CASCADE")
    _execute_script("DROP TABLE public.vendors CASCADE")

    _execute_script(
        """
        CREATE INDEX ix_parties_organisation_id ON public.parties (organisation_id);
        CREATE INDEX ix_client_party_profiles_organisation_id ON public.client_party_profiles (organisation_id);
        CREATE INDEX ix_vendor_party_profiles_organisation_id ON public.vendor_party_profiles (organisation_id);
        CREATE INDEX ix_vendor_party_profiles_vendor_code ON public.vendor_party_profiles (organisation_id, vendor_code);

        CREATE UNIQUE INDEX uq_client_party_profiles_code
            ON public.client_party_profiles (organisation_id, client_code) WHERE client_code IS NOT NULL;
        CREATE UNIQUE INDEX uq_client_party_profiles_zolexora
            ON public.client_party_profiles (organisation_id, zolexora_id)
            WHERE zolexora_id IS NOT NULL AND zolexora_id <> '';
        CREATE UNIQUE INDEX uq_client_party_profiles_gstin
            ON public.client_party_profiles (organisation_id, gstin) WHERE gstin IS NOT NULL AND gstin <> '';
        CREATE UNIQUE INDEX uq_client_party_profiles_pan
            ON public.client_party_profiles (organisation_id, pan) WHERE pan IS NOT NULL AND pan <> '';

        CREATE UNIQUE INDEX uq_vendor_party_profiles_code
            ON public.vendor_party_profiles (organisation_id, vendor_code) WHERE vendor_code IS NOT NULL;
        CREATE UNIQUE INDEX uq_vendor_party_profiles_zolexora
            ON public.vendor_party_profiles (organisation_id, zolexora_id)
            WHERE zolexora_id IS NOT NULL AND zolexora_id <> '';
        CREATE UNIQUE INDEX uq_vendor_party_profiles_gstin
            ON public.vendor_party_profiles (organisation_id, gstin) WHERE gstin IS NOT NULL AND gstin <> '';

        ALTER TABLE public.parties ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.parties FORCE ROW LEVEL SECURITY;
        CREATE POLICY parties_tenant_policy ON public.parties FOR ALL
            USING ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))
            WITH CHECK ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()));

        ALTER TABLE public.client_party_profiles ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.client_party_profiles FORCE ROW LEVEL SECURITY;
        CREATE POLICY client_party_profiles_tenant_policy ON public.client_party_profiles FOR ALL
            USING ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))
            WITH CHECK ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()));

        ALTER TABLE public.vendor_party_profiles ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.vendor_party_profiles FORCE ROW LEVEL SECURITY;
        CREATE POLICY vendor_party_profiles_tenant_policy ON public.vendor_party_profiles FOR ALL
            USING ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))
            WITH CHECK ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()));

        CREATE VIEW public.clients WITH (security_invoker = true) AS
        SELECT p.id, p.organisation_id, p.name, p.contact_person, p.email, p.phone,
               p.billing_address, cp.gstin, cp.pan, cp.payment_terms_days, cp.credit_limit,
               cp.status, cp.client_code, cp.is_zolexora_user, cp.zolexora_org_id,
               cp.zolexora_id, cp.notes, cp.created_at, cp.updated_at
        FROM public.parties p JOIN public.client_party_profiles cp ON cp.id = p.id AND cp.organisation_id = p.organisation_id;

        CREATE VIEW public.vendors WITH (security_invoker = true) AS
        SELECT p.id, p.organisation_id, p.name, vp.vendor_type, p.contact_person, p.email, p.phone,
               p.address, vp.gstin, vp.pan, vp.bank_account_name, vp.bank_account_number,
               vp.bank_ifsc, vp.bank_name, vp.status, vp.notes, vp.vendor_code, vp.zolexora_id,
               vp.created_at, vp.updated_at
        FROM public.parties p JOIN public.vendor_party_profiles vp ON vp.id = p.id AND vp.organisation_id = p.organisation_id;
        """
    )

    _execute_script(_client_view_trigger_sql())
    _execute_script(_vendor_view_trigger_sql())


def _client_view_trigger_sql() -> str:
    return """
    CREATE FUNCTION public.clients_view_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            DELETE FROM public.client_party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            IF NOT EXISTS (SELECT 1 FROM public.vendor_party_profiles WHERE id = OLD.id) THEN
                DELETE FROM public.parties WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            END IF;
            RETURN OLD;
        END IF;

        IF TG_OP = 'INSERT' THEN
            NEW.id := COALESCE(NEW.id, gen_random_uuid());
            NEW.created_at := COALESCE(NEW.created_at, now());
            NEW.updated_at := COALESCE(NEW.updated_at, now());
            INSERT INTO public.parties (id, organisation_id, name, contact_person, email, phone, billing_address, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, NEW.name, NEW.contact_person, NEW.email, NEW.phone, NEW.billing_address, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, contact_person=EXCLUDED.contact_person,
                email=EXCLUDED.email, phone=EXCLUDED.phone, billing_address=EXCLUDED.billing_address,
                updated_at=EXCLUDED.updated_at;
            INSERT INTO public.client_party_profiles (id, organisation_id, client_code, zolexora_id, gstin, pan,
                payment_terms_days, credit_limit, status, is_zolexora_user, zolexora_org_id, notes, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, NEW.client_code, NEW.zolexora_id, NEW.gstin, NEW.pan,
                COALESCE(NEW.payment_terms_days,30), COALESCE(NEW.credit_limit,0), COALESCE(NEW.status,'ACTIVE'),
                COALESCE(NEW.is_zolexora_user,false), NEW.zolexora_org_id, NEW.notes, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET client_code=EXCLUDED.client_code, zolexora_id=EXCLUDED.zolexora_id,
                gstin=EXCLUDED.gstin, pan=EXCLUDED.pan, payment_terms_days=EXCLUDED.payment_terms_days,
                credit_limit=EXCLUDED.credit_limit, status=EXCLUDED.status, is_zolexora_user=EXCLUDED.is_zolexora_user,
                zolexora_org_id=EXCLUDED.zolexora_org_id, notes=EXCLUDED.notes, updated_at=EXCLUDED.updated_at;
            RETURN NEW;
        END IF;

        UPDATE public.parties SET name=NEW.name, contact_person=NEW.contact_person, email=NEW.email,
            phone=NEW.phone, billing_address=NEW.billing_address, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id;
        UPDATE public.client_party_profiles SET client_code=NEW.client_code, zolexora_id=NEW.zolexora_id,
            gstin=NEW.gstin, pan=NEW.pan, payment_terms_days=NEW.payment_terms_days, credit_limit=NEW.credit_limit,
            status=NEW.status, is_zolexora_user=NEW.is_zolexora_user, zolexora_org_id=NEW.zolexora_org_id,
            notes=NEW.notes, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id;
        RETURN NEW;
    END $$;
    CREATE TRIGGER clients_view_write INSTEAD OF INSERT OR UPDATE OR DELETE ON public.clients
    FOR EACH ROW EXECUTE FUNCTION public.clients_view_write();
    """


def _vendor_view_trigger_sql() -> str:
    return """
    CREATE FUNCTION public.vendors_view_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER AS $$
    BEGIN
        IF TG_OP = 'DELETE' THEN
            DELETE FROM public.vendor_party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            IF NOT EXISTS (SELECT 1 FROM public.client_party_profiles WHERE id = OLD.id) THEN
                DELETE FROM public.parties WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
            END IF;
            RETURN OLD;
        END IF;

        IF TG_OP = 'INSERT' THEN
            NEW.id := COALESCE(NEW.id, gen_random_uuid());
            NEW.created_at := COALESCE(NEW.created_at, now());
            NEW.updated_at := COALESCE(NEW.updated_at, now());
            INSERT INTO public.parties (id, organisation_id, name, contact_person, email, phone, address, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, NEW.name, NEW.contact_person, NEW.email, NEW.phone, NEW.address, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, contact_person=EXCLUDED.contact_person,
                email=EXCLUDED.email, phone=EXCLUDED.phone, address=EXCLUDED.address, updated_at=EXCLUDED.updated_at;
            INSERT INTO public.vendor_party_profiles (id, organisation_id, vendor_code, zolexora_id, gstin, pan,
                vendor_type, bank_account_name, bank_account_number, bank_ifsc, bank_name, status, notes, created_at, updated_at)
            VALUES (NEW.id, NEW.organisation_id, NEW.vendor_code, NEW.zolexora_id, NEW.gstin, NEW.pan, NEW.vendor_type,
                NEW.bank_account_name, NEW.bank_account_number, NEW.bank_ifsc, NEW.bank_name,
                COALESCE(NEW.status,'ACTIVE'), NEW.notes, NEW.created_at, NEW.updated_at)
            ON CONFLICT (id) DO UPDATE SET vendor_code=EXCLUDED.vendor_code, zolexora_id=EXCLUDED.zolexora_id,
                gstin=EXCLUDED.gstin, pan=EXCLUDED.pan, vendor_type=EXCLUDED.vendor_type,
                bank_account_name=EXCLUDED.bank_account_name, bank_account_number=EXCLUDED.bank_account_number,
                bank_ifsc=EXCLUDED.bank_ifsc, bank_name=EXCLUDED.bank_name, status=EXCLUDED.status,
                notes=EXCLUDED.notes, updated_at=EXCLUDED.updated_at;
            RETURN NEW;
        END IF;

        UPDATE public.parties SET name=NEW.name, contact_person=NEW.contact_person, email=NEW.email,
            phone=NEW.phone, address=NEW.address, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id;
        UPDATE public.vendor_party_profiles SET vendor_code=NEW.vendor_code, zolexora_id=NEW.zolexora_id,
            gstin=NEW.gstin, pan=NEW.pan, vendor_type=NEW.vendor_type, bank_account_name=NEW.bank_account_name,
            bank_account_number=NEW.bank_account_number, bank_ifsc=NEW.bank_ifsc, bank_name=NEW.bank_name,
            status=NEW.status, notes=NEW.notes, updated_at=COALESCE(NEW.updated_at,now())
        WHERE id=OLD.id AND organisation_id=OLD.organisation_id;
        RETURN NEW;
    END $$;
    CREATE TRIGGER vendors_view_write INSTEAD OF INSERT OR UPDATE OR DELETE ON public.vendors
    FOR EACH ROW EXECUTE FUNCTION public.vendors_view_write();
    """


def downgrade() -> None:
    raise RuntimeError(
        "Party unification downgrade requires restoring separate client/vendor tables and rehydrating role-specific data"
    )
