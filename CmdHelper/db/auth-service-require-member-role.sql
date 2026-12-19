-- Require every AuthGuard member account to retain one valid organisation role.
-- Apply after auth-service-schema.sql. Historical members without a valid org
-- role are removed, with dependent identity data deleted by its foreign keys.
BEGIN;

-- Do not invent roles for old rows. Remove accounts that have no active,
-- same-organisation role. Their dependent identity rows cascade with deletion.
DELETE FROM public.zolexora_accounts member
WHERE member.account_type = 'member'
  AND NOT EXISTS (
    SELECT 1
    FROM public.zolexora_member_roles assignment
    JOIN public.zolexora_roles role
      ON role.id = assignment.role_id
     AND role.organization_id = member.parent_org_id
     AND role.scope = 'org'
     AND NOT role.disabled
    WHERE assignment.member_id = member.id AND assignment.scope = 'org'
  );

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

COMMIT;
