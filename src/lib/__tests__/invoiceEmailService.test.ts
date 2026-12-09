import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/lib/supabase";
import * as emailDispatchApi from "@/lib/emailDispatchApi";
import * as invoicePdf from "@/lib/invoicePdf";
import { sendInvoiceEmail } from "@/lib/invoiceEmailService";
import type { StoredInvoice } from "@/lib/invoiceStore";

const makeInvoice = (overrides: Partial<StoredInvoice> = {}): StoredInvoice => ({
  id: "inv-uuid-1",
  invoiceNumber: "PRO INV - 2026000001",
  clientId: "11111111-1111-4111-8111-111111111111",
  clientName: "Alpha Solutions Pvt. Ltd.",
  clientContact: "billing@alphasolutions.com",
  clientContacts: ["billing@alphasolutions.com"],
  contactPerson: "Praveen G",
  invoiceDate: "2026-12-09",
  dueDate: "2026-12-16",
  paymentTerms: "Net 7",
  placeOfSupply: "Karnataka (29)",
  originatingOrderId: "ORD-000020",
  poReference: "ORD-000020",
  lineItems: [
    {
      id: "li-1",
      name: "FortiGate 100F Firewall",
      qty: 2,
      unitPrice: 23364,
      taxPct: 18,
      lineTotal: 55139.04,
      productType: "physical",
      fulfillmentType: "physical",
    },
  ],
  subtotal: 46728,
  discountTotal: 0,
  taxTotal: 8411.04,
  grandTotal: 55139.04,
  paidAmount: 0,
  balanceDue: 55139.04,
  status: "Proforma Invoice",
  activity: [],
  createdAt: "2026-12-09T10:00:00Z",
  updatedAt: "2026-12-09T10:00:00Z",
  ...overrides,
});

describe("invoiceEmailService", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.spyOn(invoicePdf, "generateInvoicePdfBase64").mockResolvedValue(
      "data:application/pdf;filename=generated.pdf;base64,JVBERi0xLjQK",
    );
  });

  it("sends Proforma Invoice PDF and details to the order confirmation email from outbox", async () => {
    localStorage.setItem(
      "nido_order_confirmation_emails_v1",
      JSON.stringify({
        "ORD-000020": {
          orderNumber: "ORD-000020",
          toEmail: "praveengoja@gmail.com",
          status: "sent",
          attempts: 1,
          lastAttemptAt: "2026-12-09T09:00:00Z",
          params: {},
        },
      }),
    );

    const dispatchSpy = vi
      .spyOn(emailDispatchApi, "dispatchPlatformEmail")
      .mockResolvedValue({ sent: true, providerId: "resend_123" });

    const result = await sendInvoiceEmail(makeInvoice(), "invoice");

    expect(result).toEqual({
      recipients: ["praveengoja@gmail.com"],
      sentCount: 1,
      success: true,
    });
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "invoice_notification",
        to: ["praveengoja@gmail.com"],
        subject: expect.stringContaining("Proforma Invoice PRO INV - 2026000001"),
        htmlBody: expect.stringContaining("FortiGate 100F Firewall"),
        textBody: expect.stringContaining("ORD-000020"),
        attachments: [
          {
            filename: "PRO INV - 2026000001.pdf",
            content: "JVBERi0xLjQK",
            contentType: "application/pdf",
          },
        ],
      }),
    );
  });

  it("sends regular Invoice PDF and details to procurement_orders.requester_email from Supabase", async () => {
    (supabase as unknown as { from: unknown }).from = vi.fn((table: string) => {
      if (table === "procurement_orders") {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  requester_email: "requester.alpha@example.com",
                  client_id: "11111111-1111-4111-8111-111111111111",
                },
                error: null,
              }),
            })),
          })),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const dispatchSpy = vi
      .spyOn(emailDispatchApi, "dispatchPlatformEmail")
      .mockResolvedValue({ sent: true, providerId: "resend_456" });

    const invoice = makeInvoice({
      invoiceNumber: "INV-2026-000010",
      status: "Draft",
      clientContact: undefined,
      clientContacts: undefined,
    });

    const result = await sendInvoiceEmail(invoice, "invoice");

    expect(result).toEqual({
      recipients: ["requester.alpha@example.com"],
      sentCount: 1,
      success: true,
    });
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "invoice_notification",
        to: ["requester.alpha@example.com"],
        subject: expect.stringContaining("Invoice INV-2026-000010"),
        attachments: [
          {
            filename: "INV-2026-000010.pdf",
            content: "JVBERi0xLjQK",
            contentType: "application/pdf",
          },
        ],
      }),
    );
  });

  it("returns failure without marking sent when dispatchPlatformEmail fails", async () => {
    localStorage.setItem(
      "nido_order_confirmation_emails_v1",
      JSON.stringify({
        "ORD-000020": {
          orderNumber: "ORD-000020",
          toEmail: "praveengoja@gmail.com",
          status: "sent",
          attempts: 1,
          lastAttemptAt: "2026-12-09T09:00:00Z",
          params: {},
        },
      }),
    );

    vi.spyOn(emailDispatchApi, "dispatchPlatformEmail").mockResolvedValue({
      sent: false,
      error: "Resend API rejected request (422)",
    });

    const result = await sendInvoiceEmail(makeInvoice(), "invoice");

    expect(result).toEqual({
      recipients: ["praveengoja@gmail.com"],
      sentCount: 0,
      success: false,
      error: "Resend API rejected request (422)",
    });
  });
});
