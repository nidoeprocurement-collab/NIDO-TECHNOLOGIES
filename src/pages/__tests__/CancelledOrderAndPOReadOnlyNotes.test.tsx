import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import OrderDetailsPage from "@/pages/OrderDetailsPage";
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

describe("Cancelled Order & PO read-only Notes", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativePOsCache();
    vi.restoreAllMocks();

    (supabase as unknown as { auth: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: userUuid } } }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: userUuid } }, error: null }),
    };
  });

  it("keeps old notes visible and read-only on a Cancelled Order in OrderDetailsPage", async () => {
    const cancelledOrder = {
      id: "ORD-000099",
      dbOrderId: orderUuid,
      supabaseId: orderUuid,
      clientId: clientUuid,
      client: "Alpha Solutions Pvt. Ltd.",
      orderDate: "Dec 09, 2026",
      orderTime: "08:45 PM",
      status: "Cancelled",
      slaTime: "24h",
      slaAlert: false,
      assigned: "Pavan R K",
      assignedRole: "Platform Admin",
      assignedInitial: "P",
      assignedOn: "2026-12-09",
      assignmentCompleted: true,
      autoAssignmentStatus: "assigned",
      requester: "Praveen G",
      requesterId: "req-1",
      requesterEmail: "praveengoja@gmail.com",
      poNumber: "PO-00099",
      totalAmount: "₹33,293.70",
      totalAmountNum: 33293.7,
      cartItems: [
        {
          id: 1,
          productCode: "MPC-2026-001519",
          name: "Apple iPhone 18 Pro Glacier 256GB",
          category: "Telecommunication",
          price: "₹33,293.70",
          priceNum: 33293.7,
          quantity: 1,
          subOrderId: "SO-ORD-000099-001",
          itemStatus: "Cancelled",
          selectedVendorId: vendorUuid,
          selectedVendorName: "Alpha IT Supplies Pvt Ltd",
          productType: "physical",
          physicalType: "product",
          fulfillmentType: "physical",
          image: "",
        },
      ],
    };

    localStorage.setItem("nido_my_orders", JSON.stringify([cancelledOrder]));

    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([cancelledOrder as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([
      {
        id: "note-old-1",
        author: "Pavan R K",
        initials: "PR",
        date: "Dec 09, 2026 08:50 PM",
        text: "Historical order note before cancellation",
        visibility: "Internal",
        kind: "note",
      } as any,
    ]);

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000099"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();

    const notesHeaders = await screen.findAllByText("Notes");
    fireEvent.click(notesHeaders[notesHeaders.length - 1]);

    expect(await screen.findByText("Historical order note before cancellation")).toBeTruthy();
    expect(
      screen.getByText(/Notes are read-only while this order is cancelled, delivered, or pickup is complete/i),
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Write a note/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Send/i })).toBeNull();
  });

  it("keeps old notes and documents visible and read-only on a Cancelled PO in VendorOrderDetailPage", async () => {
    const cancelledPO = {
      dbPoId: "77777777-7777-4777-8777-777777777799",
      poNumber: "PO-00099",
      orderId: "ORD-000099",
      subOrderId: "SO-ORD-000099-001",
      subOrderIds: ["SO-ORD-000099-001"],
      vendorId: vendorUuid,
      vendorName: "Alpha IT Supplies Pvt Ltd",
      item: "Apple iPhone 18 Pro Glacier 256GB",
      sku: "SKU-1",
      qty: 1,
      unitPrice: 33293.7,
      subtotal: 33293.7,
      sgstPct: 9,
      cgstPct: 9,
      sgstAmt: 2996.43,
      cgstAmt: 2996.43,
      grandTotal: 39286.56,
      paymentTerms: "Net 30",
      status: "Cancelled" as const,
      createdOn: "2026-12-09T15:00:00Z",
      createdOnDisplay: "09/12/2026",
      items: [
        {
          subOrderId: "SO-ORD-000099-001",
          item: "Apple iPhone 18 Pro Glacier 256GB",
          sku: "SKU-1",
          productCode: "MPC-2026-001519",
          qty: 1,
          unitPrice: 33293.7,
          lineSubtotal: 33293.7,
          gstPct: 18,
          status: "Cancelled" as const,
        },
      ],
      documents: [],
      notes: [
        {
          id: "po-note-1",
          author: "Pavan R K",
          initials: "PR",
          date: "09 Dec 2026 08:50 PM",
          text: "Historical PO note before cancellation",
          visibility: "Internal" as const,
          kind: "note" as const,
        },
      ],
    };

    upsertAuthoritativePO(cancelledPO);

    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/vendors/orders/PO-00099"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/vendors/orders/:id" element={<VendorOrderDetailPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Purchase Order is Cancelled")).toBeTruthy();

    const notesHeaders = screen.getAllByText("Notes");
    fireEvent.click(notesHeaders[notesHeaders.length - 1]);

    expect(await screen.findByText("Historical PO note before cancellation")).toBeTruthy();
    expect(
      screen.getByText(/Notes are read-only because this purchase order is cancelled/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /\+ Upload Document/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add$/i })).toBeNull();
  });
});
