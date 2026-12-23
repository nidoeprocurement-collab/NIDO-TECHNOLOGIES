-- Register Procurement Order Reassignment and Vendor Order Reassignment
-- in nido_module_catalog so they can be granted to any NIDO role in
-- Configuration -> Nido Users -> Roles & Users -> Permissions.

INSERT INTO public.nido_module_catalog (
  module_key, label, group_key, group_label, parent_module_key, route_path,
  source_origin, is_core_group, is_custom, display_order, description
)
VALUES
  (
    'procurement_order_reassignment',
    'Procurement Order Reassignment',
    'core_nido_modules',
    'Core NIDO Modules',
    NULL,
    '/orders',
    'core_24',
    true,
    false,
    25,
    'Reassign procurement orders to another NIDO user from Order Details.'
  ),
  (
    'vendor_order_reassignment',
    'Vendor Order Reassignment',
    'core_nido_modules',
    'Core NIDO Modules',
    NULL,
    '/vendors/orders',
    'core_24',
    true,
    false,
    26,
    'Reassign vendor orders / purchase orders to another NIDO user from Vendor Order Detail.'
  )
ON CONFLICT (module_key) DO UPDATE SET
  label = EXCLUDED.label,
  group_key = EXCLUDED.group_key,
  group_label = EXCLUDED.group_label,
  parent_module_key = EXCLUDED.parent_module_key,
  route_path = EXCLUDED.route_path,
  source_origin = EXCLUDED.source_origin,
  is_core_group = EXCLUDED.is_core_group,
  display_order = EXCLUDED.display_order,
  description = EXCLUDED.description
WHERE public.nido_module_catalog.is_custom = false;
