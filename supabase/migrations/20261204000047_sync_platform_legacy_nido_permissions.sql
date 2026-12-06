-- Ensure RLS permission checks on core module keys (e.g. 'clients', 'vendors')
-- also honor their corresponding 1:1 platform_* module key (e.g. 'platform_clients'),
-- and backfill missing core module rows in nido_role_permissions for existing roles.

INSERT INTO public.nido_module_catalog (
  module_key, label, group_key, group_label, parent_module_key, source_origin, is_core_group, is_custom, display_order
)
VALUES
  ('finance',                          'Finance',                   'core_nido_modules', 'Core NIDO Modules', NULL,            'core_24',       true,  false, 55),
  ('approval_workflows',               'Approval Workflows',        'core_nido_modules', 'Core NIDO Modules', 'configuration', 'core_24',       false, false, 86),
  ('platform_configuration_approvals', 'Configuration › Approvals', 'platform_pages',    'Platform Pages',    'configuration', 'platform_page', false, false, 186)
ON CONFLICT (module_key) DO NOTHING;

INSERT INTO public.nido_role_permissions (
  role_id,
  module_key,
  can_view,
  can_create,
  can_edit,
  can_delete,
  can_approve,
  can_export,
  can_import,
  can_manage,
  can_configure
)
SELECT
  rp.role_id,
  mc.parent_module_key AS module_key,
  bool_or(rp.can_view) AS can_view,
  bool_or(rp.can_create) AS can_create,
  bool_or(rp.can_edit) AS can_edit,
  bool_or(rp.can_delete) AS can_delete,
  bool_or(rp.can_approve) AS can_approve,
  bool_or(rp.can_export) AS can_export,
  bool_or(rp.can_import) AS can_import,
  bool_or(rp.can_manage) AS can_manage,
  bool_or(rp.can_configure) AS can_configure
FROM public.nido_role_permissions rp
JOIN public.nido_module_catalog mc
  ON mc.module_key = rp.module_key
JOIN public.nido_module_catalog parent_mc
  ON parent_mc.module_key = mc.parent_module_key
WHERE rp.module_key = 'platform_' || mc.parent_module_key
GROUP BY rp.role_id, mc.parent_module_key
ON CONFLICT (role_id, module_key) DO UPDATE SET
  can_view = public.nido_role_permissions.can_view OR EXCLUDED.can_view,
  can_create = public.nido_role_permissions.can_create OR EXCLUDED.can_create,
  can_edit = public.nido_role_permissions.can_edit OR EXCLUDED.can_edit,
  can_delete = public.nido_role_permissions.can_delete OR EXCLUDED.can_delete,
  can_approve = public.nido_role_permissions.can_approve OR EXCLUDED.can_approve,
  can_export = public.nido_role_permissions.can_export OR EXCLUDED.can_export,
  can_import = public.nido_role_permissions.can_import OR EXCLUDED.can_import,
  can_manage = public.nido_role_permissions.can_manage OR EXCLUDED.can_manage,
  can_configure = public.nido_role_permissions.can_configure OR EXCLUDED.can_configure;

CREATE OR REPLACE FUNCTION app.has_nido_permission(
  p_module_key text,
  p_action text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_role_id uuid;
  v_is_owner boolean;
  v_parent_key text;
  v_allowed boolean;
BEGIN
  IF p_action NOT IN ('view','create','edit','delete','approve','export','import','manage','configure') THEN
    RETURN false;
  END IF;

  SELECT u.role_id, r.is_system_owner
  INTO v_role_id, v_is_owner
  FROM public.nido_users u
  JOIN public.nido_roles r ON r.id = u.role_id
  LEFT JOIN public.nido_organizations o ON o.id = u.nido_org_id
  WHERE u.auth_user_id = auth.uid()
    AND u.status = 'Active'
    AND r.status = 'Active'
    AND (u.nido_org_id IS NULL OR o.status = 'Active')
    AND app.has_verified_auth_email(u.auth_user_id, u.email, u.metadata)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_is_owner THEN
    RETURN true;
  END IF;

  SELECT CASE p_action
    WHEN 'view' THEN rp.can_view
    WHEN 'create' THEN rp.can_create
    WHEN 'edit' THEN rp.can_edit
    WHEN 'delete' THEN rp.can_delete
    WHEN 'approve' THEN rp.can_approve
    WHEN 'export' THEN rp.can_export
    WHEN 'import' THEN rp.can_import
    WHEN 'manage' THEN rp.can_manage
    WHEN 'configure' THEN rp.can_configure
  END
  INTO v_allowed
  FROM public.nido_role_permissions rp
  WHERE rp.role_id = v_role_id
    AND rp.module_key = p_module_key
  LIMIT 1;

  IF v_allowed IS NOT NULL THEN
    RETURN v_allowed;
  END IF;

  -- Fallback 1: check 1:1 platform_<module_key> if saved via RolePermissionsDialog
  SELECT CASE p_action
    WHEN 'view' THEN rp.can_view
    WHEN 'create' THEN rp.can_create
    WHEN 'edit' THEN rp.can_edit
    WHEN 'delete' THEN rp.can_delete
    WHEN 'approve' THEN rp.can_approve
    WHEN 'export' THEN rp.can_export
    WHEN 'import' THEN rp.can_import
    WHEN 'manage' THEN rp.can_manage
    WHEN 'configure' THEN rp.can_configure
  END
  INTO v_allowed
  FROM public.nido_role_permissions rp
  WHERE rp.role_id = v_role_id
    AND rp.module_key = 'platform_' || p_module_key
  LIMIT 1;

  IF v_allowed IS NOT NULL THEN
    RETURN v_allowed;
  END IF;

  -- Fallback 2: parent core module if no explicit override exists
  SELECT mc.parent_module_key
  INTO v_parent_key
  FROM public.nido_module_catalog mc
  WHERE mc.module_key = p_module_key;

  IF v_parent_key IS NULL THEN
    RETURN false;
  END IF;

  SELECT CASE p_action
    WHEN 'view' THEN rp.can_view
    WHEN 'create' THEN rp.can_create
    WHEN 'edit' THEN rp.can_edit
    WHEN 'delete' THEN rp.can_delete
    WHEN 'approve' THEN rp.can_approve
    WHEN 'export' THEN rp.can_export
    WHEN 'import' THEN rp.can_import
    WHEN 'manage' THEN rp.can_manage
    WHEN 'configure' THEN rp.can_configure
  END
  INTO v_allowed
  FROM public.nido_role_permissions rp
  WHERE rp.role_id = v_role_id
    AND rp.module_key = v_parent_key
  LIMIT 1;

  RETURN COALESCE(v_allowed, false);
END;
$$;
