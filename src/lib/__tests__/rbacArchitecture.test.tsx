import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import { PermissionsProvider, usePermissions } from "@/contexts/PermissionsContext";
import * as authCtxModule from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import {
  assignVendorProductsInSupabase,
  updateVendorProductInSupabase,
} from "@/lib/vendorProductsApi";
import { saveNidoRolePermissionsInSupabase } from "@/lib/nidoRolesApi";
import type { VendorProduct } from "@/lib/vendorStore";

function PermissionProbe({
  moduleKey,
  legacyKey,
}: {
  moduleKey: string;
  legacyKey: string;
}) {
  const { hasPermission, hasRoutePermission, isSuperAdmin, roleName } = usePermissions();
  return (
    <div>
      <span data-testid="role">{roleName}</span>
      <span data-testid="owner">{String(isSuperAdmin)}</span>
      <span data-testid="route-view">{String(hasRoutePermission(moduleKey, legacyKey, "view"))}</span>
      <span data-testid="route-create">{String(hasRoutePermission(moduleKey, legacyKey, "create"))}</span>
      <span data-testid="route-edit">{String(hasRoutePermission(moduleKey, legacyKey, "edit"))}</span>
      <span data-testid="route-delete">{String(hasRoutePermission(moduleKey, legacyKey, "delete"))}</span>
      <span data-testid="core-create">{String(hasPermission(legacyKey, "create"))}</span>
      <span data-testid="clients-view">{String(hasRoutePermission("platform_clients", "clients", "view"))}</span>
      <span data-testid="clients-edit">{String(hasRoutePermission("platform_clients", "clients", "edit"))}</span>
    </div>
  );
}

const VENDOR_UUID = "11111111-1111-4111-8111-111111111111";
const MASTER_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const sampleVendorProduct: VendorProduct = {
  id: MASTER_UUID,
  vendorId: VENDOR_UUID,
  masterProductCode: "MPC-2026-000001",
  skuCode: "SKU-001",
  productName: "Enterprise Laptop Pro",
  category: "IT Hardware",
  brand: "Dell",
  physicalType: "Physical Product",
  images: [],
  price: "55000",
  moq: "2",
  leadTime: "5 Days",
  stock: "20",
  vendorProductCode: "VPC-00001",
  addedAt: "04 Dec 2026",
  status: "Active",
};

const sampleDbVendorProductRow = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  vendor_id: VENDOR_UUID,
  master_catalogue_item_id: MASTER_UUID,
  vendor_product_code: "VPC-00001",
  vendor_sku: "SKU-001",
  price: 55000,
  currency: "INR",
  moq: 2,
  lead_time: "5 Days",
  physical_stock: 20,
  reserved_stock: 0,
  incoming_stock: 0,
  handling_charge: 0,
  delivery_charge: 0,
  other_charge: 0,
  tax_percentage: 18,
  terms: "",
  variations: [],
  digital_availability: null,
  status: "Active",
  last_stock_update: "2026-12-04T00:00:00Z",
  master_catalogue_items: {
    id: MASTER_UUID,
    master_product_code: "MPC-2026-000001",
    sku_code: "SKU-001",
    product_name: "Enterprise Laptop Pro",
    product_type: "Product",
    physical_type: "Physical Product",
    category: "IT Hardware",
    brand: "Dell",
    images: [],
  },
};

describe("Permanent RBAC Architecture (Scenarios A-F)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("Scenario A: System Owner has full permissions and can add/edit vendor products", async () => {
    vi.spyOn(authCtxModule, "useAuth").mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      isNidoAdmin: true,
      authContext: {
        authenticated: true,
        user_scope: "nido_internal",
        profile: { id: "owner-1", name: "Owner", email: "owner@nido.test" },
        role: { id: "role-owner", name: "Super Admin", is_system_owner: true },
        permissions: {},
      },
    } as unknown as ReturnType<typeof authCtxModule.useAuth>);

    render(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("owner").textContent).toBe("true");
    expect(screen.getByTestId("route-view").textContent).toBe("true");
    expect(screen.getByTestId("route-create").textContent).toBe("true");
    expect(screen.getByTestId("route-edit").textContent).toBe("true");
    expect(screen.getByTestId("route-delete").textContent).toBe("true");

    const selectMock = vi.fn().mockResolvedValue({ data: [sampleDbVendorProductRow], error: null });
    const insertMock = vi.fn(() => ({ select: selectMock }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ insert: insertMock }));

    const inserted = await assignVendorProductsInSupabase(VENDOR_UUID, [sampleVendorProduct]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].price).toBe("55000");
  });

  it("Scenario B: Platform Admin with assigned platform_vendors permissions can view, add, and edit vendor products", async () => {
    vi.spyOn(authCtxModule, "useAuth").mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      isNidoAdmin: true,
      authContext: {
        authenticated: true,
        user_scope: "nido_internal",
        profile: { id: "pa-1", name: "Platform Admin", email: "pa@nido.test" },
        role: { id: "role-pa", name: "Platform Admin", is_system_owner: false },
        permissions: {
          platform_vendors: { view: true, create: true, edit: true, delete: false },
        },
      },
    } as unknown as ReturnType<typeof authCtxModule.useAuth>);

    render(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("owner").textContent).toBe("false");
    expect(screen.getByTestId("route-view").textContent).toBe("true");
    expect(screen.getByTestId("route-create").textContent).toBe("true");
    expect(screen.getByTestId("route-edit").textContent).toBe("true");
    expect(screen.getByTestId("route-delete").textContent).toBe("false");
    expect(screen.getByTestId("core-create").textContent).toBe("true");

    // Verify Supabase insert & update succeed for Platform Admin
    const singleMock = vi.fn().mockResolvedValue({
      data: { ...sampleDbVendorProductRow, price: 60000 },
      error: null,
    });
    const selectAfterUpdate = vi.fn(() => ({ single: singleMock }));
    const eqMaster = vi.fn(() => ({ select: selectAfterUpdate }));
    const eqVendor = vi.fn(() => ({ eq: eqMaster }));
    const updateMock = vi.fn(() => ({ eq: eqVendor }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ update: updateMock }));

    const updated = await updateVendorProductInSupabase(VENDOR_UUID, MASTER_UUID, { price: "60000" });
    expect(updated.price).toBe("60000");
  });

  it("Scenario C: Platform Admin without create permission can view but is rejected by backend RLS with a clear error", async () => {
    vi.spyOn(authCtxModule, "useAuth").mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      isNidoAdmin: true,
      authContext: {
        authenticated: true,
        user_scope: "nido_internal",
        profile: { id: "pa-2", name: "Platform Admin", email: "pa2@nido.test" },
        role: { id: "role-pa", name: "Platform Admin", is_system_owner: false },
        permissions: {
          platform_vendors: { view: true, create: false, edit: false, delete: false },
        },
      },
    } as unknown as ReturnType<typeof authCtxModule.useAuth>);

    render(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("route-view").textContent).toBe("true");
    expect(screen.getByTestId("route-create").textContent).toBe("false");
    expect(screen.getByTestId("core-create").textContent).toBe("false");

    const selectMock = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "42501", message: "new row violates row-level security policy for table vendor_products" },
    });
    const insertMock = vi.fn(() => ({ select: selectMock }));
    (supabase as unknown as { from: unknown }).from = vi.fn(() => ({ insert: insertMock }));

    await expect(
      assignVendorProductsInSupabase(VENDOR_UUID, [sampleVendorProduct]),
    ).rejects.toThrow("Access denied: your role does not have permission to perform this vendor product operation.");
  });

  it("Scenario D: Another internal role receives only its assigned module actions (e.g., clients:view without clients:edit)", () => {
    vi.spyOn(authCtxModule, "useAuth").mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      isNidoAdmin: true,
      authContext: {
        authenticated: true,
        user_scope: "nido_internal",
        profile: { id: "ops-1", name: "Ops Analyst", email: "ops@nido.test" },
        role: { id: "role-ops", name: "Ops Analyst", is_system_owner: false },
        permissions: {
          platform_vendors: { view: true, create: true, edit: true, delete: false },
          platform_clients: { view: true, create: false, edit: false, delete: false },
        },
      },
    } as unknown as ReturnType<typeof authCtxModule.useAuth>);

    render(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("route-create").textContent).toBe("true");
    expect(screen.getByTestId("route-delete").textContent).toBe("false");
    expect(screen.getByTestId("clients-view").textContent).toBe("true");
    expect(screen.getByTestId("clients-edit").textContent).toBe("false");
  });

  it("Scenario E: Permission revocation updates PermissionsContext immediately on re-fetch", async () => {
    const authState = {
      isAuthenticated: true,
      isLoading: false,
      isNidoAdmin: true,
      authContext: {
        authenticated: true,
        user_scope: "nido_internal" as const,
        profile: { id: "pa-1", name: "Platform Admin", email: "pa@nido.test" },
        role: { id: "role-pa", name: "Platform Admin", is_system_owner: false },
        permissions: {
          platform_vendors: { view: true, create: true, edit: true, delete: false },
        },
      },
    };
    const spy = vi.spyOn(authCtxModule, "useAuth").mockImplementation(
      () => authState as unknown as ReturnType<typeof authCtxModule.useAuth>,
    );

    const { rerender } = render(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );
    expect(screen.getByTestId("route-create").textContent).toBe("true");

    // Simulate revocation of create permission in refreshed authContext
    act(() => {
      authState.authContext = {
        ...authState.authContext,
        permissions: {
          platform_vendors: { view: true, create: false, edit: true, delete: false },
        },
      };
    });
    rerender(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("route-create").textContent).toBe("false");
    });
    spy.mockRestore();
  });

  it("Scenario F: Client portal user has zero internal NIDO permissions", () => {
    vi.spyOn(authCtxModule, "useAuth").mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      isNidoAdmin: false,
      authContext: {
        authenticated: true,
        user_scope: "client_portal",
        profile: { id: "cu-1", name: "Client Admin", email: "ca@client.test" },
        role: { id: "cr-1", name: "Client Admin", is_system_owner: false },
        permissions: {
          vendors: { view: true, create: true, edit: true, delete: true },
        },
      },
    } as unknown as ReturnType<typeof authCtxModule.useAuth>);

    render(
      <PermissionsProvider>
        <PermissionProbe moduleKey="platform_vendors" legacyKey="vendors" />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("route-view").textContent).toBe("false");
    expect(screen.getByTestId("route-create").textContent).toBe("false");
    expect(screen.getByTestId("route-edit").textContent).toBe("false");
    expect(screen.getByTestId("core-create").textContent).toBe("false");
    expect(screen.getByTestId("clients-view").textContent).toBe("false");
  });

  it("Additional module sync: saveNidoRolePermissionsInSupabase merges platform_* into core legacy keys", async () => {
    const invokeMock = vi.fn().mockResolvedValue({ data: { success: true }, error: null });
    (supabase as unknown as { functions: { invoke: unknown } }).functions = { invoke: invokeMock };

    await saveNidoRolePermissionsInSupabase("11111111-1111-4111-8111-111111111111", {
      platform_clients: { view: true, create: false, edit: true },
      clients: { view: false, create: false, edit: false },
      platform_vendors: { view: true, create: true, edit: true },
    });

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [, options] = invokeMock.mock.calls[0];
    expect(options.body.permissions.clients).toMatchObject({ view: true, edit: true });
    expect(options.body.permissions.vendors).toMatchObject({ view: true, create: true, edit: true });
  });

  it("Database RLS migration enforces strict create-only insert on vendor_products and Master Catalogue read access", () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/20261204000048_rbac_architecture_and_rls_consistency.sql"),
      "utf8",
    );
    expect(sql).toContain("CREATE POLICY vendor_products_insert ON public.vendor_products");
    expect(sql).toContain("app.has_nido_permission('vendors', 'create')");
    expect(sql).not.toContain("app.has_nido_permission('vendors', 'edit')");
    expect(sql).toContain("CREATE POLICY master_catalogue_items_select ON public.master_catalogue_items");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.get_my_auth_context()");
  });
});
