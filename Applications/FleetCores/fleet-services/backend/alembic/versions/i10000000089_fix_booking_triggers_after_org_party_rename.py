"""Update booking/rate-card/party-role triggers for organisation_id and party_id columns.

Revision ID: i10000000089
Revises: i10000000088
Create Date: 2026-12-25

Migration i10000000088 renamed bookings.service_provider_id -> organisation_id
and bookings.customer_id -> party_id, but existing PL/pgSQL trigger functions
and the bookings party-role trigger arguments still referenced the old column names.
"""
from alembic import op

revision = "i10000000089"
down_revision = "i10000000088"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # 1. enforce_booking_rate_card_tenant(): use NEW.organisation_id
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_booking_rate_card_tenant()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
        DECLARE card_org_id UUID;
        BEGIN
            IF NEW.rate_card_version_id IS NULL THEN
                RETURN NEW;
            END IF;
            SELECT card.organisation_id INTO card_org_id
            FROM public.rate_card_versions version
            JOIN public.rate_cards card ON card.id = version.rate_card_id
            WHERE version.id = NEW.rate_card_version_id;
            IF NOT FOUND OR card_org_id IS DISTINCT FROM NEW.organisation_id THEN
                RAISE EXCEPTION 'Booking rate card must belong to the booking organisation'
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $function$;
        """
    )

    # 2. enforce_rate_card_parent_tenant(): use booking.organisation_id
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_rate_card_parent_tenant()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
        BEGIN
            IF TG_TABLE_NAME = 'rate_card_versions' AND NEW.rate_card_id IS DISTINCT FROM OLD.rate_card_id
               AND EXISTS (
                   SELECT 1 FROM public.bookings booking
                   JOIN public.rate_cards card ON card.id = NEW.rate_card_id
                   WHERE booking.rate_card_version_id = NEW.id
                     AND booking.organisation_id IS DISTINCT FROM card.organisation_id
               ) THEN
                RAISE EXCEPTION 'Rate-card version is referenced by bookings from another organisation'
                    USING ERRCODE = '23503';
            ELSIF TG_TABLE_NAME = 'rate_cards' AND NEW.organisation_id IS DISTINCT FROM OLD.organisation_id
               AND EXISTS (
                   SELECT 1 FROM public.rate_card_versions version
                   JOIN public.bookings booking ON booking.rate_card_version_id = version.id
                   WHERE version.rate_card_id = NEW.id
                     AND booking.organisation_id IS DISTINCT FROM NEW.organisation_id
               ) THEN
                RAISE EXCEPTION 'Rate card is referenced by bookings from another organisation'
                    USING ERRCODE = '23503';
            END IF;
            RETURN NEW;
        END
        $function$;
        """
    )

    # 3. enforce_party_profile_role(): support 'PARTY' (is_client OR is_vendor OR is_self)
    #    for bookings while preserving strict 'CLIENT' / 'VENDOR' checks elsewhere.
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

    # 4. Recreate bookings party-role trigger with updated column names.
    op.execute("DROP TRIGGER IF EXISTS trg_party_role_bookings_customer_id_4b50db27 ON public.bookings;")
    op.execute("DROP TRIGGER IF EXISTS trg_party_role_bookings_party_id ON public.bookings;")
    op.execute(
        """
        CREATE TRIGGER trg_party_role_bookings_party_id
        BEFORE INSERT OR UPDATE OF party_id, organisation_id ON public.bookings
        FOR EACH ROW
        EXECUTE FUNCTION public.enforce_party_profile_role('party_id', 'PARTY', 'organisation_id');
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP TRIGGER IF EXISTS trg_party_role_bookings_party_id ON public.bookings;")
    op.execute(
        """
        CREATE TRIGGER trg_party_role_bookings_customer_id_4b50db27
        BEFORE INSERT OR UPDATE OF party_id, organisation_id ON public.bookings
        FOR EACH ROW
        EXECUTE FUNCTION public.enforce_party_profile_role('customer_id', 'CLIENT', 'service_provider_id');
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_party_profile_role()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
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
        $function$;
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_booking_rate_card_tenant()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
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
        $function$;
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.enforce_rate_card_parent_tenant()
         RETURNS trigger
         LANGUAGE plpgsql
         SECURITY DEFINER
         SET search_path TO 'pg_catalog', 'public'
        AS $function$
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
        $function$;
        """
    )
