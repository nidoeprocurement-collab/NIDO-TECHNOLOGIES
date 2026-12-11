import { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/contexts/PermissionsContext';
import { getModuleKeyForPath } from '@/lib/routePermissions';
import { getPlatformModuleForPath } from '@/lib/platformModuleCatalog';
import type { ActionKey } from '@/lib/permissionsStore';
import AccessDeniedPage from '@/pages/AccessDeniedPage';
import ViewOnlyModuleGuard from '@/components/layout/ViewOnlyModuleGuard';

const MUTATION_ACTIONS: ActionKey[] = ['create', 'edit', 'delete', 'approve', 'manage', 'configure'];

/**
 * Enforces per-module RBAC on every admin (NIDO Owner Platform) route.
 * Resolves the current path to a permission module via routePermissions,
 * then checks the logged-in user's role permissions before rendering the
 * page. Client Portal users are kept inside /portal routes and use the
 * separate tenant-scoped portal permission system there.
 */
export default function PermissionGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { isClientPortalUser } = useAuth();
  const { hasPermission, hasRoutePermission, getModulePermissions, isSuperAdmin } = usePermissions();

  if (isClientPortalUser && !location.pathname.startsWith('/portal')) {
    return <Navigate to="/portal/dashboard" replace />;
  }
  if (isSuperAdmin) return <>{children}</>;

  const moduleKey = getModuleKeyForPath(location.pathname);
  if (!moduleKey) return <>{children}</>; // ungated page (home, cart, profile, etc.)

  const platformModule = getPlatformModuleForPath(location.pathname);
  const isVendorOrderDetailRoute =
    location.pathname === '/vendor-orders' || location.pathname.startsWith('/vendor-orders/');
  const canView = isVendorOrderDetailRoute
    ? hasPermission('purchase_orders', 'view') ||
      hasPermission('vendors', 'view') ||
      hasRoutePermission('platform_vendors_orders', 'vendors', 'view') ||
      hasPermission('orders', 'view')
    : platformModule
      ? hasRoutePermission(platformModule.key, platformModule.legacyKey, 'view')
      : hasPermission(moduleKey, 'view');

  if (!canView) {
    return <AccessDeniedPage />;
  }

  const hasExplicitVendorOrdersPerm =
    Object.keys(getModulePermissions('platform_vendors_orders')).length > 0;

  const canMutate = MUTATION_ACTIONS.some((action) =>
    isVendorOrderDetailRoute
      ? hasExplicitVendorOrdersPerm
        ? hasPermission('platform_vendors_orders', action)
        : hasPermission('purchase_orders', action) ||
          hasPermission('vendors', action) ||
          hasPermission('orders', action)
      : platformModule
        ? hasRoutePermission(platformModule.key, platformModule.legacyKey, action)
        : hasPermission(moduleKey, action),
  );

  return <ViewOnlyModuleGuard isReadOnly={!canMutate}>{children}</ViewOnlyModuleGuard>;
}
