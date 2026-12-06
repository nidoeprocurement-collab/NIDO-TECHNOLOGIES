const prefetchedPaths = new Set<string>();

const ROUTE_LOADERS: Record<string, () => Promise<unknown>> = {
  "/": () => import("@/pages/MainDashboard"),
  "/dashboard": () => import("@/pages/MainDashboard"),
  "/shop": () => import("@/pages/ShopPage"),
  "/cart": () => import("@/pages/CartPage"),
  "/orders": () => import("@/pages/MyOrderPage"),
  "/my-orders": () => import("@/pages/MyOrderPage"),
  "/clients": () => import("@/pages/ClientsPage"),
  "/vendors": () => import("@/pages/VendorsPage"),
  "/vendor-orders": () => import("@/pages/VendorOrdersPage"),
  "/my-requests": () => import("@/pages/MyRequestsPage"),
  "/my-renewals": () => import("@/pages/MyRenewalsPage"),
  "/reports": () => import("@/pages/ReportsPage"),
  "/configuration": () => import("@/pages/ConfigurationPage"),
  "/configuration/sla": () => import("@/pages/SLASettingsPage"),
  "/configuration/approvals": () => import("@/pages/ApprovalWorkflowsPage"),
  "/configuration/auto-assignment": () => import("@/pages/AutoAssignmentPage"),
  "/portal/dashboard": () => import("@/pages/ClientPortalDashboard"),
  "/portal/catalog": () => import("@/pages/ClientCatalogPage"),
  "/portal/shop/cart": () => import("@/pages/CartPage"),
  "/portal/orders": () => import("@/pages/MyOrderPage"),
  "/portal/approvals": () => import("@/pages/ClientPortalApprovalsPage"),
};

export function prefetchRoute(path?: string | null): void {
  if (!path || path === "#") return;
  const cleanPath = path.split("?")[0];
  if (prefetchedPaths.has(cleanPath)) return;
  const loader = ROUTE_LOADERS[cleanPath];
  if (!loader) return;
  prefetchedPaths.add(cleanPath);
  void loader().catch(() => {
    prefetchedPaths.delete(cleanPath);
  });
}

export function prefetchCoreRoutesIdle(isClientPortalUser: boolean): () => void {
  if (typeof window === "undefined") return () => {};
  const targets = isClientPortalUser
    ? ["/portal/dashboard", "/portal/catalog", "/portal/shop/cart", "/portal/orders"]
    : ["/dashboard", "/orders", "/clients", "/vendors", "/shop", "/reports", "/configuration"];

  const run = () => {
    targets.forEach((path) => prefetchRoute(path));
  };

  const w = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  if (typeof w.requestIdleCallback === "function") {
    const id = w.requestIdleCallback(run, { timeout: 2000 });
    return () => w.cancelIdleCallback?.(id);
  }

  const timer = window.setTimeout(run, 1200);
  return () => window.clearTimeout(timer);
}
