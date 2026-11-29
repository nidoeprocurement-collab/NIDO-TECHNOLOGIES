import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter } from "react-router-dom";
import ReportsPage from "@/pages/ReportsPage";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      email: "admin@nido.example.com",
      name: "Admin User",
      userType: "nido_admin",
    },
    isNidoAdmin: true,
    isClientPortalUser: false,
    authContext: {
      authenticated: true,
      user_scope: "nido_internal",
      profile: {
        id: "user-1",
        name: "Admin User",
        email: "admin@nido.example.com",
      },
      role: {
        is_system_owner: false,
      },
      permissions: {},
    },
  }),
}));

vi.mock("@/contexts/PermissionsContext", () => ({
  usePermissions: () => ({
    hasPermission: (moduleKey: string, action: string) =>
      moduleKey === "reports" && action === "view",
    hasRoutePermission: () => true,
    getModulePermissions: () => ({ view: true }),
    isSuperAdmin: false,
    roleName: "Reports Viewer",
  }),
}));

describe("ReportsPage", () => {
  it("renders ReportsCenterUI and FinancialReconciliationCard using PermissionsContext without crashing", () => {
    render(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: /^Reports$/i })).toBeInTheDocument();
    expect(screen.getByText(/Financial & Procurement Reconciliation/i)).toBeInTheDocument();
  });
});
