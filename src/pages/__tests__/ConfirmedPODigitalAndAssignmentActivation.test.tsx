import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import VendorOrderDetailPage from "@/pages/VendorOrderDetailPage";
import { MyOrdersProvider } from "@/contexts/MyOrdersContext";
import { supabase } from "@/lib/supabase";
import * as ordersApi from "@/lib/ordersApi";
import { upsertAuthoritativePO, resetAuthoritativePOsCache } from "@/lib/purchaseOrderStore";

const orderUuid = "11111111-1111-4111-8111-111111111111";
const clientUuid = "22222222-2222-4222-8222-222222222222";
const vendorUuid = "33333333-3333-4333-8333-333333333333";
const userUuid = "44444444-4444-4444-8444-444444444444";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: userUuid, name: "Pavan R K", email: "pavan@nidotech.com", role: "Platform Admin" },
    isAuthenticated: true,
    isClientPortalUser: false,
    isImpersonating: false,
  }),
}));

vi.mock("@/contexts/PermissionsContext", () => ({
  usePermissions: () => ({
    isSuperAdmin: true,
    hasPermission: () => true,
    hasRoutePermission: () => true,
    getModulePermissions: () => ({ view: true, edit: true }),
  }),
}));

describe("Confirmed PO Activation & Digital Provisioning Inspection", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativePOsCache();
    vi.restoreAllMocks();

    (supabase as unknown as { auth: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: userUuid } } }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: userUuid } }, error: null }),
    };

    const masterOrder = {
      id: "ORD-000025",
      dbOrderId: orderUuid,
      supabaseId: orderUuid,
      clientId: clientUuid,
      client: "Alpha Solutions Pvt. Ltd.",
      orderDate: "Dec 11, 2026",
      orderTime: "04:00 PM",
      status: "Processing",
      slaTime: "24h",
      slaAlert: false,
      assigned: "Pavan R K",
      assignedRole: "Platform Admin",
      assignedInitial: "P",
      assignedOn: "2026-12-11",
      assignmentCompleted: false,
      requester: "Praveen G",
      requesterId: "req-1",
      requesterEmail: "praveengoja@gmail.com",
      poNumber: "PO-00025",
      totalAmount: "₹9,600.00",
      totalAmountNum: 9600,
      cartItems: [],
    };
    localStorage.setItem("nido_my_orders", JSON.stringify([masterOrder]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([masterOrder as any]);
  });

  it("activates a Confirmed Digital PO immediately without Order Assignment Required and uses Digital Provisioning Receipt", async () => {
    upsertAuthoritativePO({
      dbPoId: "77777777-7777-4777-8777-777777777725",
      poNumber: "PO-00025",
      orderId: "ORD-000025",
      subOrderId: "SO-ORD-000025-001",
      subOrderIds: ["SO-ORD-000025-001"],
      vendorId: vendorUuid,
      vendorName: "Beta Cloud Solutions Pvt Ltd",
      item: "Microsoft 365 Business Standard",
      sku: "SKU-DIG-1",
      qty: 2,
      unitPrice: 4800,
      subtotal: 9600,
      sgstPct: 9,
      cgstPct: 9,
      sgstAmt: 864,
      cgstAmt: 864,
      grandTotal: 11328,
      paymentTerms: "Net 30",
      status: "Processing",
      createdOn: "2026-12-11T10:00:00Z",
      createdOnDisplay: "11/12/2026",
      items: [
        {
          subOrderId: "SO-ORD-000025-001",
          item: "Microsoft 365 Business Standard",
          sku: "SKU-DIG-1",
          productCode: "MPC-2026-000102",
          productType: "digital",
          physicalType: "Digital License",
          qty: 2,
          unitPrice: 4800,
          lineSubtotal: 9600,
          gstPct: 18,
          status: "Processing",
        },
      ],
      documents: [],
      notes: [],
    });

    render(
      <MemoryRouter initialEntries={["/vendors/orders/PO-00025"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/vendors/orders/:id" element={<VendorOrderDetailPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Microsoft 365 Business Standard")).toBeTruthy();
    expect(screen.queryByText(/Order Assignment Required/i)).toBeNull();

    const inspectBtn = screen.getByRole("button", { name: "Record Provisioning / Inspect" });
    fireEvent.click(inspectBtn);

    expect(await screen.findByText(/Digital Provisioning Receipt & Inspection/i)).toBeTruthy();
    expect(screen.queryByText("Damaged")).toBeNull();
  }, 15000);

  it("keeps Physical PO Record GRN / Inspect unchanged", async () => {
    upsertAuthoritativePO({
      dbPoId: "77777777-7777-4777-8777-777777777726",
      poNumber: "PO-00026",
      orderId: "ORD-000025",
      subOrderId: "SO-ORD-000025-002",
      subOrderIds: ["SO-ORD-000025-002"],
      vendorId: vendorUuid,
      vendorName: "Alpha IT Supplies Pvt Ltd",
      item: "Kobra Box File",
      sku: "SKU-PHYS-1",
      qty: 5,
      unitPrice: 560,
      subtotal: 2800,
      sgstPct: 9,
      cgstPct: 9,
      sgstAmt: 252,
      cgstAmt: 252,
      grandTotal: 3304,
      paymentTerms: "Net 30",
      status: "Processing",
      createdOn: "2026-12-11T10:00:00Z",
      createdOnDisplay: "11/12/2026",
      items: [
        {
          subOrderId: "SO-ORD-000025-002",
          item: "Kobra Box File",
          sku: "SKU-PHYS-1",
          productCode: "MPC-2026-000101",
          productType: "physical",
          physicalType: "Physical Product",
          qty: 5,
          unitPrice: 560,
          lineSubtotal: 2800,
          gstPct: 18,
          status: "Processing",
        },
      ],
      documents: [],
      notes: [],
    });

    render(
      <MemoryRouter initialEntries={["/vendors/orders/PO-00026"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/vendors/orders/:id" element={<VendorOrderDetailPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Kobra Box File")).toBeTruthy();
    expect(screen.queryByText(/Order Assignment Required/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Record GRN / Inspect" })).toBeTruthy();
  }, 15000);
});
