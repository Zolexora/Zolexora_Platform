"""Link newly created client/vendor roles to matching Party identities."""
from alembic import op

revision = "i10000000072"
down_revision = "i10000000071"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.clients_view_write() RETURNS trigger
        LANGUAGE plpgsql SECURITY INVOKER AS $$
        DECLARE matched_id uuid; match_count integer;
        BEGIN
            IF TG_OP = 'DELETE' THEN
                DELETE FROM public.client_party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
                IF NOT EXISTS (SELECT 1 FROM public.vendor_party_profiles WHERE id = OLD.id) THEN
                    DELETE FROM public.parties WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
                END IF;
                RETURN OLD;
            END IF;

            IF TG_OP = 'INSERT' THEN
                SELECT count(DISTINCT vp.id), (array_agg(DISTINCT vp.id ORDER BY vp.id))[1]
                INTO match_count, matched_id
                FROM public.vendor_party_profiles vp
                WHERE vp.organisation_id = NEW.organisation_id
                  AND ((NEW.gstin IS NOT NULL AND btrim(NEW.gstin) <> '' AND upper(btrim(vp.gstin)) = upper(btrim(NEW.gstin)))
                    OR (NEW.pan IS NOT NULL AND btrim(NEW.pan) <> '' AND upper(btrim(vp.pan)) = upper(btrim(NEW.pan)))
                    OR (NEW.zolexora_id IS NOT NULL AND btrim(NEW.zolexora_id) <> '' AND lower(btrim(vp.zolexora_id)) = lower(btrim(NEW.zolexora_id))));
                IF match_count > 1 THEN
                    RAISE EXCEPTION 'Party match is ambiguous; resolve duplicate vendor identities before adding the client role';
                END IF;
                NEW.id := COALESCE(matched_id, NEW.id, gen_random_uuid());
                NEW.created_at := COALESCE(NEW.created_at, now());
                NEW.updated_at := COALESCE(NEW.updated_at, now());
                INSERT INTO public.parties (id, organisation_id, name, contact_person, email, phone, billing_address, created_at, updated_at)
                VALUES (NEW.id, NEW.organisation_id, NEW.name, NEW.contact_person, NEW.email, NEW.phone, NEW.billing_address, NEW.created_at, NEW.updated_at)
                ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, contact_person=COALESCE(EXCLUDED.contact_person,parties.contact_person),
                    email=COALESCE(EXCLUDED.email,parties.email), phone=COALESCE(EXCLUDED.phone,parties.phone),
                    billing_address=COALESCE(EXCLUDED.billing_address,parties.billing_address), updated_at=EXCLUDED.updated_at;
                INSERT INTO public.client_party_profiles (id, organisation_id, client_code, zolexora_id, gstin, pan,
                    payment_terms_days, credit_limit, status, is_zolexora_user, zolexora_org_id, notes, created_at, updated_at)
                VALUES (NEW.id, NEW.organisation_id, NEW.client_code, NEW.zolexora_id, NEW.gstin, NEW.pan,
                    COALESCE(NEW.payment_terms_days,30), COALESCE(NEW.credit_limit,0), COALESCE(NEW.status,'ACTIVE'),
                    COALESCE(NEW.is_zolexora_user,false), NEW.zolexora_org_id, NEW.notes, NEW.created_at, NEW.updated_at);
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
        """
    )
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.vendors_view_write() RETURNS trigger
        LANGUAGE plpgsql SECURITY INVOKER AS $$
        DECLARE matched_id uuid; match_count integer;
        BEGIN
            IF TG_OP = 'DELETE' THEN
                DELETE FROM public.vendor_party_profiles WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
                IF NOT EXISTS (SELECT 1 FROM public.client_party_profiles WHERE id = OLD.id) THEN
                    DELETE FROM public.parties WHERE id = OLD.id AND organisation_id = OLD.organisation_id;
                END IF;
                RETURN OLD;
            END IF;

            IF TG_OP = 'INSERT' THEN
                SELECT count(DISTINCT cp.id), (array_agg(DISTINCT cp.id ORDER BY cp.id))[1]
                INTO match_count, matched_id
                FROM public.client_party_profiles cp
                WHERE cp.organisation_id = NEW.organisation_id
                  AND ((NEW.gstin IS NOT NULL AND btrim(NEW.gstin) <> '' AND upper(btrim(cp.gstin)) = upper(btrim(NEW.gstin)))
                    OR (NEW.pan IS NOT NULL AND btrim(NEW.pan) <> '' AND upper(btrim(cp.pan)) = upper(btrim(NEW.pan)))
                    OR (NEW.zolexora_id IS NOT NULL AND btrim(NEW.zolexora_id) <> '' AND lower(btrim(cp.zolexora_id)) = lower(btrim(NEW.zolexora_id))));
                IF match_count > 1 THEN
                    RAISE EXCEPTION 'Party match is ambiguous; resolve duplicate client identities before adding the vendor role';
                END IF;
                NEW.id := COALESCE(matched_id, NEW.id, gen_random_uuid());
                NEW.created_at := COALESCE(NEW.created_at, now());
                NEW.updated_at := COALESCE(NEW.updated_at, now());
                INSERT INTO public.parties (id, organisation_id, name, contact_person, email, phone, address, created_at, updated_at)
                VALUES (NEW.id, NEW.organisation_id, NEW.name, NEW.contact_person, NEW.email, NEW.phone, NEW.address, NEW.created_at, NEW.updated_at)
                ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, contact_person=COALESCE(EXCLUDED.contact_person,parties.contact_person),
                    email=COALESCE(EXCLUDED.email,parties.email), phone=COALESCE(EXCLUDED.phone,parties.phone),
                    address=COALESCE(EXCLUDED.address,parties.address), updated_at=EXCLUDED.updated_at;
                INSERT INTO public.vendor_party_profiles (id, organisation_id, vendor_code, zolexora_id, gstin, pan,
                    vendor_type, bank_account_name, bank_account_number, bank_ifsc, bank_name, status, notes, created_at, updated_at)
                VALUES (NEW.id, NEW.organisation_id, NEW.vendor_code, NEW.zolexora_id, NEW.gstin, NEW.pan, NEW.vendor_type,
                    NEW.bank_account_name, NEW.bank_account_number, NEW.bank_ifsc, NEW.bank_name,
                    COALESCE(NEW.status,'ACTIVE'), NEW.notes, NEW.created_at, NEW.updated_at);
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
        """
    )


def downgrade() -> None:
    # Restore the earlier trigger functions; the compatibility views still preserve all rows.
    raise RuntimeError("Party role auto-linking downgrade requires restoring the prior trigger functions")
