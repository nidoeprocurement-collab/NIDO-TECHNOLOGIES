import { describe, it, expect, beforeEach, vi } from "vitest";

const {
  mockUpload,
  mockRemove,
  mockRpc,
  mockFrom,
  mockHasSession,
} = vi.hoisted(() => ({
  mockUpload: vi.fn(),
  mockRemove: vi.fn(),
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockHasSession: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: mockHasSession() ? { user: { id: "u-1" } } : null },
      })),
    },
    storage: {
      from: vi.fn(() => ({
        upload: mockUpload,
        remove: mockRemove,
      })),
    },
    rpc: mockRpc,
    from: mockFrom,
  },
}));

vi.mock("@/lib/financeApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/financeApi")>();
  return {
    ...actual,
    hasAuthenticatedSupabaseSession: vi.fn(async () => Boolean(mockHasSession())),
  };
});

import { attachPOPdfToPO } from "../generatePO";
import { getPOByNumber, savePO, type StoredPO } from "../purchaseOrderStore";

function createSamplePO(poNumber: string, itemOverrides: Partial<StoredPO["items"][number]> = {}): StoredPO {
  return {
    poNumber,
    orderId: "ORD-TEST-1",
    vendorId: "22222222-2222-4222-8222-222222222222",
    vendorName: "Acme Supply",
    vendorCode: "ACME",
    vendorEmail: "vendor@acme.com",
    vendorPhone: "9876543210",
    vendorGstin: "29ABCDE1234F1Z5",
    vendorAddress: "123 Industrial Rd, Bengaluru",
    paymentTerms: "Net 30",
    status: "Confirmed",
    createdOn: new Date().toISOString(),
    createdOnDisplay: "13 Nov 2026",
    requestedDelivery: "20 Nov 2026",
    subtotal: 1000,
    sgstPct: 9,
    sgstAmt: 90,
    cgstPct: 9,
    cgstAmt: 90,
    grandTotal: 1180,
    items: [
      {
        subOrderId: "SUB-1",
        productCode: "PROD-1",
        item: "Test Item",
        hsnCode: "8471",
        qty: 1,
        unitPrice: 1000,
        gstPct: 18,
        lineSubtotal: 1000,
        status: "Processing",
        ...itemOverrides,
      },
    ],
    documents: [],
    notes: [],
  };
}

function mockReloadedPOWithDoc(poNumber: string) {
  const docKey = `doc-${poNumber}-pdf`;
  mockUpload.mockResolvedValue({ data: { path: `po-pdfs/${poNumber}/${docKey}.pdf` }, error: null });
  mockRpc.mockResolvedValue({ data: { id: "doc-row-1" }, error: null });
  mockFrom.mockReturnValue({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        maybeSingle: vi.fn().mockResolvedValue({
          data: {
            id: "po-uuid-1",
            po_number: poNumber,
            order_number: "ORD-TEST-1",
            vendor_id: "22222222-2222-4222-8222-222222222222",
            vendor_name: "Acme Supply",
            status: "Confirmed",
            created_on: new Date().toISOString(),
            created_on_display: "13 Nov 2026",
            qty: 1,
            unit_price: 1000,
            subtotal: 1000,
            sgst_pct: 9,
            cgst_pct: 9,
            sgst_amt: 90,
            cgst_amt: 90,
            grand_total: 1180,
            purchase_order_items: [],
            purchase_order_status_history: [],
            purchase_order_documents: [
              {
                id: "doc-row-1",
                purchase_order_id: "po-uuid-1",
                doc_key: docKey,
                name: `${poNumber}.pdf`,
                ext: "pdf",
                doc_type: "Purchase Order",
                uploaded_by: "System",
                uploaded_on: "09 Dec 2026",
                storage_bucket: "vendor-documents",
                storage_path: `po-pdfs/${poNumber}/${docKey}.pdf`,
                file_size: "10 KB",
                data_url: null,
              },
            ],
          },
          error: null,
        }),
      })),
    })),
  });
}

describe("attachPOPdfToPO", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockHasSession.mockReturnValue(true);
  });

  it("generates and attaches a PO PDF document via Supabase for physical product POs", async () => {
    savePO(createSamplePO("PO-PHYS-101", { productType: "Physical" }));
    mockReloadedPOWithDoc("PO-PHYS-101");

    const docs = await attachPOPdfToPO("PO-PHYS-101");

    expect(docs).toHaveLength(1);
    expect(docs[0].name).toBe("PO-PHYS-101.pdf");
    expect(docs[0].type).toBe("Purchase Order");
    expect(docs[0].ext).toBe("pdf");
    expect(docs[0].storageBucket).toBe("vendor-documents");
    expect(docs[0].storagePath).toBe("po-pdfs/PO-PHYS-101/doc-PO-PHYS-101-pdf.pdf");
  });

  it("generates and attaches a PO PDF document via Supabase for digital product POs", async () => {
    savePO(
      createSamplePO("PO-DIG-202", {
        item: "Cloud License",
        productType: "Digital",
        licenseType: "Subscription",
        deliveryMethod: "Email",
      }),
    );
    mockReloadedPOWithDoc("PO-DIG-202");

    const docs = await attachPOPdfToPO("PO-DIG-202");

    expect(docs).toHaveLength(1);
    expect(docs[0].name).toBe("PO-DIG-202.pdf");
    expect(docs[0].type).toBe("Purchase Order");
    expect(docs[0].storageBucket).toBe("vendor-documents");
  });

  it("rejects unauthenticated callers with a clear authentication error and never writes to localStorage", async () => {
    mockHasSession.mockReturnValue(false);
    savePO(createSamplePO("PO-UNAUTH-303", { productType: "Physical" }));

    await expect(attachPOPdfToPO("PO-UNAUTH-303")).rejects.toThrow(/Authentication required/i);

    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    const stored = getPOByNumber("PO-UNAUTH-303");
    expect(stored?.documents).toEqual([]);
    expect(localStorage.getItem("nido_docs_ORD-TEST-1")).toBeNull();
  });
});
