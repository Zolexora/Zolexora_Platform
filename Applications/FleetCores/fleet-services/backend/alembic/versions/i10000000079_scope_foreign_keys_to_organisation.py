"""Enforce same-organisation references for tenant-owned rows."""

from alembic import op

revision = "i10000000079"
down_revision = "i10000000078"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        DO $tenant_fk$
        DECLARE
            fk RECORD;
            has_unique_pair BOOLEAN;
            has_mismatch BOOLEAN;
            tenant_fk_name TEXT;
            unique_name TEXT;
            delete_action TEXT;
            update_action TEXT;
        BEGIN
            FOR fk IN
                SELECT c.conname,
                       child_ns.nspname AS child_schema,
                       child.relname AS child_table,
                       parent_ns.nspname AS parent_schema,
                       parent.relname AS parent_table,
                       child_key.attname AS child_column,
                       child_key.attnum AS child_attnum,
                       parent_key.attnum AS parent_id_attnum,
                       parent_org.attnum AS parent_org_attnum,
                       child_org.attname AS child_tenant_column,
                       parent_org.attname AS parent_tenant_column,
                       c.confdeltype,
                       c.confupdtype
                FROM pg_constraint c
                JOIN pg_class child ON child.oid = c.conrelid
                JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
                JOIN pg_class parent ON parent.oid = c.confrelid
                JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
                JOIN pg_attribute child_key
                  ON child_key.attrelid = c.conrelid AND child_key.attnum = c.conkey[1]
                JOIN pg_attribute parent_key
                  ON parent_key.attrelid = c.confrelid AND parent_key.attnum = c.confkey[1]
                JOIN pg_attribute child_org
                  ON child_org.attrelid = c.conrelid
                 AND child_org.attname IN ('organisation_id', 'service_provider_id')
                 AND NOT child_org.attisdropped
                JOIN pg_attribute parent_org
                  ON parent_org.attrelid = c.confrelid
                 AND parent_org.attname IN ('organisation_id', 'service_provider_id')
                 AND NOT parent_org.attisdropped
                WHERE c.contype = 'f'
                  AND child_ns.nspname = 'public'
                  AND parent_ns.nspname = 'public'
                  -- Organisations are global parents, not tenant-owned rows.
                  AND parent.relname <> 'organisations'
                  AND cardinality(c.conkey) = 1
                  AND cardinality(c.confkey) = 1
                  AND (
                      (child_org.attname = 'organisation_id' AND parent_org.attname = 'organisation_id')
                      OR (child_org.attname = 'service_provider_id' AND parent_org.attname IN ('organisation_id', 'service_provider_id'))
                  )
                  AND parent_key.attname = 'id'
                ORDER BY child.relname, c.conname
            LOOP
                EXECUTE format(
                    'SELECT EXISTS (SELECT 1 FROM %I.%I child_row '
                    'LEFT JOIN %I.%I parent_row ON parent_row.id = child_row.%I '
                    'WHERE child_row.%I IS NOT NULL '
                    'AND parent_row.%I IS DISTINCT FROM child_row.%I)',
                    fk.child_schema, fk.child_table,
                    fk.parent_schema, fk.parent_table,
                    fk.child_column, fk.child_column,
                    fk.parent_tenant_column, fk.child_tenant_column
                ) INTO has_mismatch;
                IF has_mismatch THEN
                    RAISE EXCEPTION 'Cannot add tenant FK for %.% column %: existing rows reference a different organisation',
                        fk.child_table, fk.conname, fk.child_column;
                END IF;

                SELECT EXISTS (
                    SELECT 1 FROM pg_constraint parent_constraint
                    WHERE parent_constraint.conrelid = format('%I.%I', fk.parent_schema, fk.parent_table)::regclass
                      AND parent_constraint.contype IN ('p', 'u')
                      AND parent_constraint.conkey = ARRAY[fk.parent_id_attnum, fk.parent_org_attnum]::smallint[]
                ) INTO has_unique_pair;
                unique_name := 'uq_tenantref_' || fk.parent_table;
                IF NOT has_unique_pair THEN
                    EXECUTE format(
                        'ALTER TABLE %I.%I ADD CONSTRAINT %I UNIQUE (id, %I)',
                        fk.parent_schema, fk.parent_table, unique_name, fk.parent_tenant_column
                    );
                END IF;

                tenant_fk_name := 'fk_tenant_' || left(fk.child_table, 20) || '_' ||
                    left(fk.child_column, 12) || '_' ||
                    left(md5(fk.child_table || '.' || fk.child_column || '.' || fk.parent_table), 8);
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint existing_fk
                    WHERE existing_fk.conrelid = format('%I.%I', fk.child_schema, fk.child_table)::regclass
                      AND existing_fk.conname = tenant_fk_name
                ) THEN
                    delete_action := CASE fk.confdeltype
                        WHEN 'r' THEN 'RESTRICT'
                        WHEN 'c' THEN 'CASCADE'
                        WHEN 'n' THEN format('SET NULL (%I)', fk.child_column)
                        WHEN 'd' THEN format('SET DEFAULT (%I)', fk.child_column)
                        ELSE 'NO ACTION'
                    END;
                    update_action := CASE fk.confupdtype
                        WHEN 'r' THEN 'RESTRICT'
                        WHEN 'c' THEN 'CASCADE'
                        WHEN 'n' THEN format('SET NULL (%I)', fk.child_column)
                        WHEN 'd' THEN format('SET DEFAULT (%I)', fk.child_column)
                        ELSE 'NO ACTION'
                    END;
                    EXECUTE format(
                        'ALTER TABLE %I.%I ADD CONSTRAINT %I '
                        'FOREIGN KEY (%I, %I) '
                        'REFERENCES %I.%I (id, %I) '
                        'ON DELETE %s ON UPDATE %s',
                        fk.child_schema, fk.child_table, tenant_fk_name,
                        fk.child_column, fk.child_tenant_column,
                        fk.parent_schema, fk.parent_table, fk.parent_tenant_column,
                        delete_action, update_action
                    );
                END IF;
            END LOOP;
        END
        $tenant_fk$;
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_party_profile_role()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public
        AS $party_role$
        DECLARE
            party_id UUID;
            tenant_org_id UUID;
            has_client_role BOOLEAN;
            has_vendor_role BOOLEAN;
        BEGIN
            party_id := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
            IF party_id IS NULL THEN
                RETURN NEW;
            END IF;
            tenant_org_id := (to_jsonb(NEW) ->> TG_ARGV[2])::uuid;
            SELECT profile.is_client, profile.is_vendor
            INTO has_client_role, has_vendor_role
            FROM public.party_profiles profile
            WHERE profile.id = party_id
              AND profile.organisation_id = tenant_org_id;
            IF NOT FOUND OR (TG_ARGV[1] = 'CLIENT' AND NOT has_client_role)
                        OR (TG_ARGV[1] = 'VENDOR' AND NOT has_vendor_role) THEN
                RAISE EXCEPTION 'Party % has no % role in this organisation', party_id, TG_ARGV[1]
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $party_role$;
        """
    )
    op.execute(
        """

        DO $party_role_triggers$
        DECLARE
            relation RECORD;
            trigger_name TEXT;
            required_role TEXT;
        BEGIN
            FOR relation IN
                SELECT child_ns.nspname AS child_schema,
                       child.relname AS child_table,
                       child_key.attname AS child_column,
                       CASE
                           WHEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=child.oid AND a.attname='organisation_id' AND NOT a.attisdropped)
                           THEN 'organisation_id'
                           ELSE 'service_provider_id'
                       END AS tenant_column
                FROM pg_constraint c
                JOIN pg_class child ON child.oid = c.conrelid
                JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
                JOIN pg_class parent ON parent.oid = c.confrelid
                JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
                JOIN pg_attribute child_key
                  ON child_key.attrelid = c.conrelid AND child_key.attnum = c.conkey[1]
                JOIN pg_attribute parent_key
                  ON parent_key.attrelid = c.confrelid AND parent_key.attnum = c.confkey[1]
                WHERE c.contype = 'f'
                  AND child_ns.nspname = 'public'
                  AND parent_ns.nspname = 'public'
                  AND parent.relname = 'party_profiles'
                  AND parent_key.attname = 'id'
                  AND cardinality(c.conkey) = 1
                  AND cardinality(c.confkey) = 1
                  AND (
                      EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=child.oid AND a.attname='organisation_id' AND NOT a.attisdropped)
                      OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=child.oid AND a.attname='service_provider_id' AND NOT a.attisdropped)
                  )
                ORDER BY child.relname, child_key.attname
            LOOP
                required_role := CASE relation.child_column
                    WHEN 'vendor_id' THEN 'VENDOR'
                    WHEN 'customer_id' THEN 'CLIENT'
                    WHEN 'client_id' THEN 'CLIENT'
                    ELSE NULL
                END;
                IF required_role IS NULL THEN
                    CONTINUE;
                END IF;
                trigger_name := 'trg_party_role_' || left(relation.child_table, 24) || '_' ||
                    left(relation.child_column, 12) || '_' ||
                    left(md5(relation.child_table || '.' || relation.child_column), 8);
                IF NOT EXISTS (
                    SELECT 1 FROM pg_trigger t
                    JOIN pg_class child ON child.oid = t.tgrelid
                    JOIN pg_namespace n ON n.oid = child.relnamespace
                    WHERE n.nspname = relation.child_schema
                      AND child.relname = relation.child_table
                      AND t.tgname = trigger_name
                      AND NOT t.tgisinternal
                ) THEN
                    EXECUTE format(
                        'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF %I, %I '
                        'ON %I.%I FOR EACH ROW EXECUTE FUNCTION public.enforce_party_profile_role(%L, %L, %L)',
                        trigger_name, relation.child_column, relation.tenant_column,
                        relation.child_schema, relation.child_table,
                        relation.child_column, required_role, relation.tenant_column
                    );
                END IF;
            END LOOP;
        END
        $party_role_triggers$;
        """
    )
    op.execute(
        """
        DO $booking_rate_card_preflight$
        BEGIN
            IF EXISTS (
                SELECT 1
                FROM public.bookings booking
                JOIN public.rate_card_versions version ON version.id = booking.rate_card_version_id
                JOIN public.rate_cards card ON card.id = version.rate_card_id
                WHERE booking.rate_card_version_id IS NOT NULL
                  AND card.organisation_id IS DISTINCT FROM booking.service_provider_id
            ) THEN
                RAISE EXCEPTION 'Cannot enforce booking rate-card tenant ownership: existing rows reference another organisation';
            END IF;
        END
        $booking_rate_card_preflight$;
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_booking_rate_card_tenant()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public
        AS $booking_rate_card$
        DECLARE card_org_id UUID;
        BEGIN
            IF NEW.rate_card_version_id IS NULL THEN
                RETURN NEW;
            END IF;
            SELECT card.organisation_id INTO card_org_id
            FROM public.rate_card_versions version
            JOIN public.rate_cards card ON card.id = version.rate_card_id
            WHERE version.id = NEW.rate_card_version_id;
            IF NOT FOUND OR card_org_id IS DISTINCT FROM NEW.service_provider_id THEN
                RAISE EXCEPTION 'Booking rate card must belong to the service provider organisation'
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $booking_rate_card$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_booking_rate_card_tenant
        BEFORE INSERT OR UPDATE OF rate_card_version_id, service_provider_id
        ON public.bookings FOR EACH ROW
        EXECUTE FUNCTION public.enforce_booking_rate_card_tenant()
        """
    )
    op.execute(
        """

        CREATE OR REPLACE FUNCTION public.enforce_rate_card_parent_tenant()
        RETURNS trigger
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, public
        AS $rate_card_parent$
        BEGIN
            IF TG_TABLE_NAME = 'rate_card_versions' AND NEW.rate_card_id IS DISTINCT FROM OLD.rate_card_id
               AND EXISTS (
                   SELECT 1 FROM public.bookings booking
                   JOIN public.rate_cards card ON card.id = NEW.rate_card_id
                   WHERE booking.rate_card_version_id = NEW.id
                     AND booking.service_provider_id IS DISTINCT FROM card.organisation_id
               ) THEN
                RAISE EXCEPTION 'Rate-card version is referenced by bookings from another organisation'
                    USING ERRCODE = '23503';
            ELSIF TG_TABLE_NAME = 'rate_cards' AND NEW.organisation_id IS DISTINCT FROM OLD.organisation_id
               AND EXISTS (
                   SELECT 1 FROM public.rate_card_versions version
                   JOIN public.bookings booking ON booking.rate_card_version_id = version.id
                   WHERE version.rate_card_id = NEW.id
                     AND booking.service_provider_id IS DISTINCT FROM NEW.organisation_id
               ) THEN
                RAISE EXCEPTION 'Rate card is referenced by bookings from another organisation'
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $rate_card_parent$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_rate_card_version_booking_tenant
        BEFORE UPDATE OF rate_card_id ON public.rate_card_versions
        FOR EACH ROW EXECUTE FUNCTION public.enforce_rate_card_parent_tenant()
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_rate_card_booking_tenant
        BEFORE UPDATE OF organisation_id ON public.rate_cards
        FOR EACH ROW EXECUTE FUNCTION public.enforce_rate_card_parent_tenant()
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DO $tenant_fk_down$
        DECLARE item RECORD;
        BEGIN
            FOR item IN
                SELECT n.nspname AS schema_name, t.relname AS table_name, c.conname
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE c.contype = 'f' AND c.conname LIKE 'fk_tenant_%'
            LOOP
                EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', item.schema_name, item.table_name, item.conname);
            END LOOP;
            FOR item IN
                SELECT n.nspname AS schema_name, t.relname AS table_name, trigger.tgname
                FROM pg_trigger trigger
                JOIN pg_class t ON t.oid = trigger.tgrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE trigger.tgname LIKE 'trg_party_role_%' AND NOT trigger.tgisinternal
            LOOP
                EXECUTE format('DROP TRIGGER %I ON %I.%I', item.tgname, item.schema_name, item.table_name);
            END LOOP;
            FOR item IN
                SELECT n.nspname AS schema_name, t.relname AS table_name, c.conname
                FROM pg_constraint c
                JOIN pg_class t ON t.oid = c.conrelid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE c.contype = 'u' AND c.conname LIKE 'uq_tenantref_%'
            LOOP
                EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', item.schema_name, item.table_name, item.conname);
            END LOOP;
        END
        $tenant_fk_down$;
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_booking_rate_card_tenant ON public.bookings")
    op.execute("DROP TRIGGER IF EXISTS trg_rate_card_version_booking_tenant ON public.rate_card_versions")
    op.execute("DROP TRIGGER IF EXISTS trg_rate_card_booking_tenant ON public.rate_cards")
    op.execute("DROP FUNCTION IF EXISTS public.enforce_party_profile_role()")
    op.execute("DROP FUNCTION IF EXISTS public.enforce_booking_rate_card_tenant()")
    op.execute("DROP FUNCTION IF EXISTS public.enforce_rate_card_parent_tenant()")
