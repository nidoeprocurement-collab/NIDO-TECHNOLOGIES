import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import PermissionGate from "@/components/layout/PermissionGate";

let mockPermissions: Record<string, Record<string, boolean>> = {};

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    isClientPortalUser: false,
  }),
}));

vi.mock("@/contexts/PermissionsContext", () => ({
  usePermissions: () => ({
    isSuperAdmin: false,
    hasPermission: (moduleKey: string, action: string) =>
      Boolean(mockPermissions[moduleKey]?.[action]),
    hasRoutePermission: (moduleKey: string, legacyKey: string, action: string) =>
      Boolean(
        mockPermissions[moduleKey]?.[action] ||
          mockPermissions[legacyKey]?.[action],
      ),
    getModulePermissions: (moduleKey: string) => mockPermissions[moduleKey] ?? {},
  }),
}));

function SampleModulePage() {
  return (
    <div>
      <input type="search" placeholder="Search items..." />
      <input type="text" aria-label="PO Notes" defaultValue="Initial" />
      <button type="button" role="tab">Details</button>
      <button type="button">Back</button>
      <button type="button">Download PDF</button>
      <button type="button">Edit Assignment</button>
      <button type="button">Cancel PO</button>
      <button type="button">Record GRN / Inspect</button>
      <button type="button">⋮</button>
    </div>
  );
}

describe("ViewOnlyModuleGuard via PermissionGate", () => {
  beforeEach(() => {
    mockPermissions = {};
  });

  it("enforces view-only UI when user only has view permission", async () => {
    mockPermissions = {
      platform_vendors_orders: { view: true },
      purchase_orders: { view: true, edit: true },
      vendors: { view: true, edit: true },
    };

    render(
      <MemoryRouter initialEntries={["/vendor-orders/PO-00017"]}>
        <PermissionGate>
          <Routes>
            <Route path="/vendor-orders/:id" element={<SampleModulePage />} />
          </Routes>
        </PermissionGate>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/View-only access/i)).toBeTruthy();

    await waitFor(() => {
      expect((screen.getByRole("button", { name: "Edit Assignment" }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole("button", { name: "Cancel PO" }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole("button", { name: "Record GRN / Inspect" }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole("button", { name: "⋮" }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByLabelText("PO Notes") as HTMLInputElement).readOnly).toBe(true);
    });

    // View, navigation, tabs, download, and search controls remain active
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Download PDF" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("tab", { name: "Details" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByPlaceholderText("Search items...") as HTMLInputElement).readOnly).toBe(false);
  });

  it("keeps edit controls active when user has edit permission", () => {
    mockPermissions = {
      purchase_orders: { view: true, edit: true },
    };

    render(
      <MemoryRouter initialEntries={["/vendor-orders/PO-00017"]}>
        <PermissionGate>
          <Routes>
            <Route path="/vendor-orders/:id" element={<SampleModulePage />} />
          </Routes>
        </PermissionGate>
      </MemoryRouter>,
    );

    expect(screen.queryByText(/View-only access/i)).toBeNull();
    expect((screen.getByRole("button", { name: "Edit Assignment" }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Cancel PO" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
