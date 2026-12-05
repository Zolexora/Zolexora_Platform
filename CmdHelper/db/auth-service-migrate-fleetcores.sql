-- Move AuthGuard product scopes and permissions from the retired TMS slug to
-- the canonical FleetCores slug. Safe to rerun.
BEGIN;

UPDATE public.zolexora_accounts
SET product_scope = 'fleetcores'
WHERE product_scope IN ('tms', 'zolexora_tms');

-- Merge duplicate legacy role assignments into an already existing FleetCores
-- assignment before changing the member-role unique key.
DELETE FROM public.zolexora_member_roles legacy
USING public.zolexora_member_roles canonical
WHERE legacy.scope IN ('tms', 'zolexora_tms')
  AND canonical.member_id = legacy.member_id
  AND canonical.scope = 'fleetcores';

-- If a matching FleetCores role already exists, copy its grants and redirect
-- assignments before removing the duplicate role.
INSERT INTO public.zolexora_role_permissions (role_id, permission_key, effect)
SELECT canonical.id,
       CASE
         WHEN legacy_permission.permission_key LIKE 'tms:%'
           THEN 'fleetcores:' || substr(legacy_permission.permission_key, 5)
         WHEN legacy_permission.permission_key LIKE 'zolexora_tms:%'
           THEN 'fleetcores:' || substr(legacy_permission.permission_key, 14)
         ELSE legacy_permission.permission_key
       END,
       legacy_permission.effect
FROM public.zolexora_roles legacy
JOIN public.zolexora_roles canonical
  ON canonical.organization_id = legacy.organization_id
 AND canonical.scope = 'fleetcores'
 AND canonical.key = legacy.key
JOIN public.zolexora_role_permissions legacy_permission
  ON legacy_permission.role_id = legacy.id
WHERE legacy.scope IN ('tms', 'zolexora_tms')
ON CONFLICT (role_id, permission_key) DO NOTHING;

UPDATE public.zolexora_member_roles member_role
SET role_id = canonical.id,
    scope = 'fleetcores'
FROM public.zolexora_roles legacy
JOIN public.zolexora_roles canonical
  ON canonical.organization_id = legacy.organization_id
 AND canonical.scope = 'fleetcores'
 AND canonical.key = legacy.key
WHERE member_role.role_id = legacy.id
  AND legacy.scope IN ('tms', 'zolexora_tms');

DELETE FROM public.zolexora_roles legacy
USING public.zolexora_roles canonical
WHERE legacy.scope IN ('tms', 'zolexora_tms')
  AND canonical.organization_id = legacy.organization_id
  AND canonical.scope = 'fleetcores'
  AND canonical.key = legacy.key;

UPDATE public.zolexora_roles
SET scope = 'fleetcores'
WHERE scope IN ('tms', 'zolexora_tms');

UPDATE public.zolexora_member_roles
SET scope = 'fleetcores'
WHERE scope IN ('tms', 'zolexora_tms');

-- Convert stored permission keys, removing duplicates where a canonical key
-- already exists for the same role or member.
DELETE FROM public.zolexora_role_permissions legacy
USING public.zolexora_role_permissions canonical
WHERE legacy.permission_key LIKE 'tms:%'
  AND canonical.role_id = legacy.role_id
  AND canonical.permission_key = 'fleetcores:' || substr(legacy.permission_key, 5);

UPDATE public.zolexora_role_permissions
SET permission_key = 'fleetcores:' || substr(permission_key, 5)
WHERE permission_key LIKE 'tms:%';

DELETE FROM public.zolexora_member_overrides legacy
USING public.zolexora_member_overrides canonical
WHERE legacy.permission_key LIKE 'tms:%'
  AND canonical.member_id = legacy.member_id
  AND canonical.permission_key = 'fleetcores:' || substr(legacy.permission_key, 5);

UPDATE public.zolexora_member_overrides
SET permission_key = 'fleetcores:' || substr(permission_key, 5)
WHERE permission_key LIKE 'tms:%';

-- Move the registered catalog. Conflicting legacy rows are redundant once the
-- same canonical permission exists.
DELETE FROM public.zolexora_permission_catalog legacy
USING public.zolexora_permission_catalog canonical
WHERE legacy.product = 'tms'
  AND canonical.product = 'fleetcores'
  AND canonical.key = 'fleetcores:' || substr(legacy.key, 5);

UPDATE public.zolexora_permission_catalog
SET key = 'fleetcores:' || substr(key, 5),
    product = 'fleetcores',
    updated_at = now()
WHERE product = 'tms';

-- Old catalog history is development data; the next registration starts the
-- canonical FleetCores version history from the current permissions.
DELETE FROM public.zolexora_catalog_versions
WHERE product IN ('tms', 'zolexora_tms');

-- Existing access tokens expire shortly. Revoke their refresh sessions now and
-- discard any short-lived PKCE codes created for the former product slug.
UPDATE public.zolexora_sessions
SET product = 'fleetcores',
    revoked_at = COALESCE(revoked_at, now()),
    revoked_reason = COALESCE(revoked_reason, 'fleetcores_scope_migration')
WHERE product IN ('tms', 'zolexora_tms');

DELETE FROM public.zolexora_oauth_codes
WHERE product IN ('tms', 'zolexora_tms');

COMMIT;
