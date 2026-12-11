import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import PermissionGate from "@/components/layout/PermissionGate";

let mockPermissions: Record<string, { view?: boolean }> = {};

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    isClientPortalUser: false,
  }),
}));

vi.mock("@/contexts/PermissionsContext", () => ({
  usePermissions: () => ({
    isSuperAdmin: false,
    hasPermission: (moduleKey: string, action: string) =>
      Boolean(mockPermissions[moduleKey]?.[action as "view"]),
    hasRoutePermission: (moduleKey: string, legacyKey: string, action: string) =>
      Boolean(
        mockPermissions[moduleKey]?.[action as "view"] ||
          mockPermissions[legacyKey]?.[action as "view"],
      ),
    getModulePermissions: (moduleKey: string) => mockPermissions[moduleKey] ?? {},
  }),
}));

describe("PermissionGate for /vendor-orders/:id (PO Details)", () => {
  beforeEach(() => {
    mockPermissions = {};
  });

  it("allows Procurement Head (purchase_orders + vendors + platform_vendors_orders, without orders) to open PO Details", () => {
    mockPermissions = {
      platform_vendors_orders: { view: true },
      vendors: { view: true },
      purchase_orders: { view: true },
      purchases: { view: true },
      dashboard: { view: true },
      reports: { view: true },
      approvals: { view: true },
    };

    render(
      <MemoryRouter initialEntries={["/vendor-orders/PO-00017"]}>
        <PermissionGate>
          <Routes>
            <Route path="/vendor-orders/:id" element={<div>PO DETAIL CONTENT</div>} />
          </Routes>
        </PermissionGate>
      </MemoryRouter>,
    );

    expect(screen.getByText("PO DETAIL CONTENT")).toBeTruthy();
    expect(screen.queryByText("Access Denied")).toBeNull();
  });

  it("blocks users who have none of purchase_orders, vendors, or orders permissions", () => {
    mockPermissions = {
      dashboard: { view: true },
      reports: { view: true },
    };

    render(
      <MemoryRouter initialEntries={["/vendor-orders/PO-00017"]}>
        <PermissionGate>
          <Routes>
            <Route path="/vendor-orders/:id" element={<div>PO DETAIL CONTENT</div>} />
          </Routes>
        </PermissionGate>
      </MemoryRouter>,
    );

    expect(screen.queryByText("PO DETAIL CONTENT")).toBeNull();
    expect(screen.getByText("Access Denied")).toBeTruthy();
  });
});
