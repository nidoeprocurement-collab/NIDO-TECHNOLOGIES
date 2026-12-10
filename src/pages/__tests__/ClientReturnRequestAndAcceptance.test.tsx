import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import OrderDetailsPage from "@/pages/OrderDetailsPage";
import { MyOrdersProvider } from "@/contexts/MyOrdersContext";
import { supabase } from "@/lib/supabase";
import * as ordersApi from "@/lib/ordersApi";
import * as returnsApi from "@/lib/returnsApi";
import { upsertAuthoritativePO, resetAuthoritativePOsCache } from "@/lib/purchaseOrderStore";

const orderUuid = "11111111-1111-4111-8111-111111111111";
const clientUuid = "22222222-2222-4222-8222-222222222222";
const vendorUuid = "33333333-3333-4333-8333-333333333333";
const userUuid = "44444444-4444-4444-8444-444444444444";
const returnReqUuid = "55555555-5555-4555-8555-555555555555";

let mockIsClientPortalUser = true;

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: mockIsClientPortalUser
      ? { id: userUuid, name: "Praveen G", email: "praveengoja@gmail.com", role: "Client Admin", clientId: clientUuid }
      : { id: userUuid, name: "Pavan R K", email: "pavan@nidotech.com", role: "Platform Admin" },
    isAuthenticated: true,
    isClientPortalUser: mockIsClientPortalUser,
    isImpersonating: false,
  }),
}));

function buildOrder(itemStatus: string) {
  return {
    id: "ORD-000088",
    dbOrderId: orderUuid,
    supabaseId: orderUuid,
    clientId: clientUuid,
    client: "Alpha Solutions Pvt. Ltd.",
    createdAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    orderDate: "Dec 10, 2026",
    orderTime: "10:00 AM",
    status: itemStatus,
    slaTime: "24h",
    slaAlert: false,
    assigned: "Pavan R K",
    assignedRole: "Platform Admin",
    assignedInitial: "P",
    assignedOn: "2026-12-10",
    assignmentCompleted: true,
    autoAssignmentStatus: "assigned",
    requester: "Praveen G",
    requesterId: "req-1",
    requesterEmail: "praveengoja@gmail.com",
    poNumber: "PO-00088",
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
        subOrderId: "SO-ORD-000088-001",
        itemStatus,
        deliveredAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        selectedVendorId: vendorUuid,
        selectedVendorName: "Alpha IT Supplies Pvt Ltd",
        productType: "physical",
        physicalType: "product",
        fulfillmentType: "physical",
        image: "",
      },
    ],
  };
}

describe("Client Portal Return Request -> NIDO Acceptance -> Status Sync", () => {
  beforeEach(() => {
    localStorage.clear();
    resetAuthoritativePOsCache();
    vi.restoreAllMocks();
    mockIsClientPortalUser = true;

    (supabase as unknown as { auth: unknown }).auth = {
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: userUuid } } }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: userUuid } }, error: null }),
    };

    upsertAuthoritativePO({
      dbPoId: "77777777-7777-4777-8777-777777777788",
      poNumber: "PO-00088",
      orderId: "ORD-000088",
      subOrderId: "SO-ORD-000088-001",
      subOrderIds: ["SO-ORD-000088-001"],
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
      status: "Delivered",
      createdOn: "2026-12-10T05:00:00Z",
      createdOnDisplay: "10/12/2026",
      items: [
        {
          subOrderId: "SO-ORD-000088-001",
          item: "Apple iPhone 18 Pro Glacier 256GB",
          sku: "SKU-1",
          productCode: "MPC-2026-001519",
          qty: 1,
          unitPrice: 33293.7,
          lineSubtotal: 33293.7,
          gstPct: 18,
          status: "Delivered",
        },
      ],
      documents: [],
      notes: [],
    });
  });

  it("shows Delivered + Return Request Raised and disables Raise Return Request after client submits return", async () => {
    const order = buildOrder("Delivered");
    localStorage.setItem("nido_my_orders", JSON.stringify([order]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([order as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);
    const reqSpy = vi
      .spyOn(returnsApi, "requestItemReturnInSupabase")
      .mockResolvedValue({ id: returnReqUuid, return_number: "RET-00001" } as any);

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000088"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Apple iPhone 18 Pro Glacier 256GB")).toBeTruthy();

    fireEvent.click(screen.getAllByText("⋮")[0]);
    const raiseReturnBtn = (await screen.findByText("Raise Return Request")).closest("button") as HTMLButtonElement;
    expect(raiseReturnBtn.disabled).toBe(false);
    fireEvent.click(raiseReturnBtn);

    fireEvent.change(await screen.findByRole("combobox"), {
      target: { value: "Damaged / Defective" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Submit Return Request/i }));

    await waitFor(() => {
      expect(reqSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: orderUuid,
          reason: "Damaged / Defective",
        }),
      );
    });

    // Close confirmation modal
    const doneBtn = await screen.findByRole("button", { name: "Done" });
    fireEvent.click(doneBtn);

    // Status column keeps Delivered badge and shows Return Request Raised below it
    expect(await screen.findByText("Return Request Raised")).toBeTruthy();

    // 3-dot menu Raise Return Request is now inactive
    fireEvent.click(screen.getAllByText("⋮")[0]);
    const lockedReturnBtn = (await screen.findByText("Return Request Raised", { selector: "button" })).closest(
      "button",
    ) as HTMLButtonElement;
    expect(lockedReturnBtn.disabled).toBe(true);
  }, 15000);

  it("allows NIDO user to accept return request and updates status to Return Request Accepted", async () => {
    mockIsClientPortalUser = false;
    const order = buildOrder("Return Request Raised");
    localStorage.setItem("nido_my_orders", JSON.stringify([order]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([order as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);
    vi.spyOn(returnsApi, "loadReturnRequestsFromSupabase").mockResolvedValue([
      {
        id: returnReqUuid,
        return_number: "RET-00001",
        order_id: orderUuid,
        status: "Requested",
        return_request_items: [{ id: "rri-1", sub_order_id: "SO-ORD-000088-001" }],
      } as any,
    ]);
    const reviewSpy = vi
      .spyOn(returnsApi, "reviewReturnRequestInSupabase")
      .mockResolvedValue({ id: returnReqUuid, status: "Approved" } as any);

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000088"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    const acceptBtn = await screen.findByRole("button", { name: "Accept Return Request" });
    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(reviewSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          returnRequestId: returnReqUuid,
          decision: "Approved",
        }),
      );
    });

    expect(await screen.findByText("Return Request Accepted")).toBeTruthy();
  }, 15000);

  it("shows Return Request Accepted in Client Portal once NIDO accepts the return request", async () => {
    mockIsClientPortalUser = true;
    const order = buildOrder("Return Request Accepted");
    localStorage.setItem("nido_my_orders", JSON.stringify([order]));
    vi.spyOn(ordersApi, "loadOrdersFromSupabase").mockResolvedValue([order as any]);
    vi.spyOn(ordersApi, "loadOrderNotesFromSupabase").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/orders/ORD-000088"]}>
        <MyOrdersProvider>
          <Routes>
            <Route path="/orders/:id" element={<OrderDetailsPage />} />
          </Routes>
        </MyOrdersProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Return Request Accepted")).toBeTruthy();
  }, 15000);
});
