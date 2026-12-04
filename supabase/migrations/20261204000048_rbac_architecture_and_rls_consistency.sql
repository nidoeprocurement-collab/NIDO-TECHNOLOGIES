-- Permanent RBAC consistency fixes:
-- 1. Enforce strict action separation on vendor_products_insert (require 'create', not 'edit').
-- 2. Allow internal users with Vendors or Clients view permission to SELECT Master Catalogue
--    items for product assignment workflows (INSERT/UPDATE/DELETE remain Master Catalogue-only).
-- 3. Keep get_my_auth_context() permissions map consistent with app.has_nido_permission()
--    so 1:1 platform_<core_key> grants are reflected for both frontend and RLS.

DROP POLICY IF EXISTS vendor_products_insert ON public.vendor_products;
CREATE POLICY vendor_products_insert ON public.vendor_products
  FOR INSERT TO authenticated
  WITH CHECK (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('vendors', 'create')
      OR app.has_nido_permission('platform_vendors', 'create')
    )
  );

DROP POLICY IF EXISTS master_catalogue_items_select ON public.master_catalogue_items;
CREATE POLICY master_catalogue_items_select ON public.master_catalogue_items
  FOR SELECT TO authenticated
  USING (
    app.is_nido_internal()
    AND (
      app.has_nido_permission('master_catalogue', 'view')
      OR app.has_nido_permission('platform_configuration_master_catalogue', 'view')
      OR app.has_nido_permission('vendors', 'view')
      OR app.has_nido_permission('platform_vendors', 'view')
      OR app.has_nido_permission('clients', 'view')
      OR app.has_nido_permission('platform_clients', 'view')
    )
  );

CREATE OR REPLACE FUNCTION public.get_my_auth_context()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_nido record;
  v_client record;
  v_perms jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('authenticated', false, 'reason', 'unauthenticated');
  END IF;

  SELECT
    u.id, u.employee_id, u.name, u.email, u.department, u.designation,
    u.status AS user_status, u.force_password_change, u.metadata,
    r.id AS role_id, r.name AS role_name, r.is_system_owner, r.status AS role_status,
    o.status AS org_status
  INTO v_nido
  FROM public.nido_users u
  JOIN public.nido_roles r ON r.id = u.role_id
  LEFT JOIN public.nido_organizations o ON o.id = u.nido_org_id
  WHERE u.auth_user_id = v_uid
  LIMIT 1;

  IF FOUND THEN
    IF NOT app.has_verified_auth_email(v_uid, v_nido.email, v_nido.metadata) THEN
      RETURN jsonb_build_object('authenticated', false, 'reason', 'email_mismatch_pending');
    END IF;
    IF v_nido.user_status <> 'Active' OR v_nido.role_status <> 'Active'
       OR (v_nido.org_status IS NOT NULL AND v_nido.org_status <> 'Active') THEN
      RETURN jsonb_build_object('authenticated', false, 'reason', 'inactive_or_suspended');
    END IF;

    IF v_nido.is_system_owner THEN
      SELECT COALESCE(jsonb_object_agg(mc.module_key, jsonb_build_object(
        'view', true, 'create', true, 'edit', true,
        'delete', true, 'approve', true, 'export', true,
        'import', true, 'manage', true, 'configure', true
      )), '{}'::jsonb)
      INTO v_perms
      FROM public.nido_module_catalog mc;
    ELSE
      SELECT COALESCE(jsonb_object_agg(mc.module_key, jsonb_build_object(
        'view',      COALESCE(rp.can_view,      plat.can_view,      prp.can_view,      false),
        'create',    COALESCE(rp.can_create,    plat.can_create,    prp.can_create,    false),
        'edit',      COALESCE(rp.can_edit,      plat.can_edit,      prp.can_edit,      false),
        'delete',    COALESCE(rp.can_delete,    plat.can_delete,    prp.can_delete,    false),
        'approve',   COALESCE(rp.can_approve,   plat.can_approve,   prp.can_approve,   false),
        'export',    COALESCE(rp.can_export,    plat.can_export,    prp.can_export,    false),
        'import',    COALESCE(rp.can_import,    plat.can_import,    prp.can_import,    false),
        'manage',    COALESCE(rp.can_manage,    plat.can_manage,    prp.can_manage,    false),
        'configure', COALESCE(rp.can_configure, plat.can_configure, prp.can_configure, false)
      )), '{}'::jsonb)
      INTO v_perms
      FROM public.nido_module_catalog mc
      LEFT JOIN public.nido_role_permissions rp
        ON rp.role_id = v_nido.role_id AND rp.module_key = mc.module_key
      LEFT JOIN public.nido_role_permissions plat
        ON plat.role_id = v_nido.role_id AND plat.module_key = ('platform_' || mc.module_key)
      LEFT JOIN public.nido_role_permissions prp
        ON prp.role_id = v_nido.role_id AND prp.module_key = mc.parent_module_key
      WHERE rp.module_key IS NOT NULL OR plat.module_key IS NOT NULL OR prp.module_key IS NOT NULL;
    END IF;

    RETURN jsonb_build_object(
      'authenticated', true,
      'user_scope', 'nido_internal',
      'profile', jsonb_build_object(
        'id', v_nido.id,
        'employee_id', v_nido.employee_id,
        'name', v_nido.name,
        'email', v_nido.email,
        'department', v_nido.department,
        'designation', v_nido.designation,
        'force_password_change', v_nido.force_password_change
      ),
      'role', jsonb_build_object(
        'id', v_nido.role_id,
        'name', v_nido.role_name,
        'is_system_owner', v_nido.is_system_owner
      ),
      'permissions', v_perms
    );
  END IF;

  SELECT
    cu.id, cu.client_id, cu.user_type, cu.name, cu.email, cu.department, cu.designation,
    cu.status AS user_status, cu.metadata,
    co.client_code, co.name AS client_name, co.status AS org_status,
    cr.id AS role_id, cr.name AS role_name, cr.status AS role_status
  INTO v_client
  FROM public.client_users cu
  JOIN public.client_organizations co ON co.id = cu.client_id
  LEFT JOIN public.client_roles cr ON cr.id = cu.client_role_id AND cr.client_id = cu.client_id
  WHERE cu.auth_user_id = v_uid
  LIMIT 1;

  IF FOUND THEN
    IF NOT app.has_verified_auth_email(v_uid, v_client.email, v_client.metadata) THEN
      RETURN jsonb_build_object('authenticated', false, 'reason', 'email_mismatch_pending');
    END IF;
    IF v_client.user_status <> 'active' OR v_client.org_status <> 'Active'
       OR (v_client.role_id IS NOT NULL AND v_client.role_status <> 'active')
       OR (v_client.user_type <> 'client_admin' AND v_client.role_id IS NULL) THEN
      RETURN jsonb_build_object('authenticated', false, 'reason', 'inactive_or_suspended');
    END IF;

    IF v_client.user_type = 'client_admin' THEN
      SELECT COALESCE(jsonb_object_agg(cmc.module_key, jsonb_build_object(
        'view', true, 'create', true, 'edit', true,
        'delete', true, 'approve', true, 'export', true,
        'import', true, 'manage', true, 'configure', true
      )), '{}'::jsonb)
      INTO v_perms
      FROM public.client_module_catalog cmc;
    ELSE
      SELECT COALESCE(jsonb_object_agg(cmc.module_key, jsonb_build_object(
        'view',      COALESCE(crp.can_view,      false),
        'create',    COALESCE(crp.can_create,    false),
        'edit',      COALESCE(crp.can_edit,      false),
        'delete',    COALESCE(crp.can_delete,    false),
        'approve',   COALESCE(crp.can_approve,   false),
        'export',    COALESCE(crp.can_export,    false),
        'import',    COALESCE(crp.can_import,    false),
        'manage',    COALESCE(crp.can_manage,    false),
        'configure', COALESCE(crp.can_configure, false)
      )), '{}'::jsonb)
      INTO v_perms
      FROM public.client_module_catalog cmc
      LEFT JOIN public.client_role_permissions crp
        ON crp.client_id = v_client.client_id
       AND crp.client_role_id = v_client.role_id
       AND crp.module_key = cmc.module_key
      WHERE crp.module_key IS NOT NULL;
    END IF;

    RETURN jsonb_build_object(
      'authenticated', true,
      'user_scope', 'client_portal',
      'profile', jsonb_build_object(
        'id', v_client.id,
        'client_id', v_client.client_id,
        'client_code', v_client.client_code,
        'client_name', v_client.client_name,
        'user_type', v_client.user_type,
        'name', v_client.name,
        'email', v_client.email,
        'department', v_client.department,
        'designation', v_client.designation
      ),
      'role', jsonb_build_object(
        'id', v_client.role_id,
        'name', COALESCE(v_client.role_name, 'Client Admin'),
        'is_system_owner', false
      ),
      'permissions', v_perms
    );
  END IF;

  RETURN jsonb_build_object('authenticated', false, 'reason', 'unprovisioned');
END;
$$;
