const DIGITAL_FULFILLMENT_STAGES = [
  "Pending",
  "Provisioning",
  "Provisioned",
  "Activated & Completed",
];

const VENDOR_DIGITAL_FULFILLMENT_STAGES = [
  "Pending",
  "Provisioning",
  "Provisioned",
];

/** Digital fulfillment stages for Order Details: Pending -> Provisioning -> Provisioned -> Activated & Completed. */
export function getDigitalFulfillmentStatusSequence(_quantity?: number | string): string[] {
  return [...DIGITAL_FULFILLMENT_STAGES];
}

/** Vendor-facing digital fulfillment stages for PO Details: Pending -> Provisioning -> Provisioned. */
export function getVendorDigitalFulfillmentStatusSequence(_quantity?: number | string): string[] {
  return [...VENDOR_DIGITAL_FULFILLMENT_STAGES];
}

/** Format a partial milestone only when the operator supplies an actual completed count. */
export function formatPartiallyProvisionedStatus(
  completedQuantity: number,
  totalQuantity: number,
): string | null {
  if (
    !Number.isInteger(completedQuantity)
    || !Number.isInteger(totalQuantity)
    || totalQuantity < 2
    || completedQuantity < 1
    || completedQuantity >= totalQuantity
  ) {
    return null;
  }
  return `Partially Provisioned (${completedQuantity}/${totalQuantity})`;
}

export function deriveDigitalFulfillmentStatus(
  lines: Array<{ status: string; quantity: number | string }>,
): string {
  if (lines.length === 0) return "Pending";
  const active = lines.filter((line) => String(line.status || "").trim().toLowerCase() !== "cancelled");
  if (active.length === 0) return "Cancelled";

  const indices = active.map((line) => getDigitalFulfillmentStatusIndex(String(line.status || "Pending").trim()));

  if (indices.every((index) => index >= 3)) return "Activated & Completed";
  if (indices.every((index) => index >= 2)) return "Provisioned";
  if (indices.some((index) => index >= 1)) return "Provisioning";
  return "Pending";
}

/** Finds a digital stage in Order Details, mapping legacy stages cleanly. */
export function getDigitalFulfillmentStatusIndex(
  status: string,
  quantity?: number | string,
): number {
  const sequence = getDigitalFulfillmentStatusSequence(quantity);
  const normalizedStatus = String(status || "").trim();
  const lower = normalizedStatus.toLowerCase();
  if (lower === "confirmed" || lower === "processing") {
    return sequence.indexOf("Provisioning");
  }

  const stage = normalizedStatus.replace(/\s+\([^)]*\)$/, "");
  const stageLower = stage.toLowerCase();
  if (stageLower === "partially provisioned") {
    return sequence.indexOf("Provisioning");
  }
  if (stageLower === "validated") {
    return sequence.indexOf("Provisioned");
  }
  if (stageLower === "activated" || stageLower === "completed" || stageLower === "activated & completed") {
    return sequence.indexOf("Activated & Completed");
  }
  return sequence.findIndex((option) => option.toLowerCase() === stageLower);
}

/** Finds a vendor-facing digital stage in PO Details (Pending -> Provisioning -> Provisioned). */
export function getVendorDigitalFulfillmentStatusIndex(
  status: string,
  quantity?: number | string,
): number {
  const sequence = getVendorDigitalFulfillmentStatusSequence(quantity);
  const normalizedStatus = String(status || "").trim();
  const lower = normalizedStatus.toLowerCase();
  if (lower === "confirmed" || lower === "processing") {
    return sequence.indexOf("Provisioning");
  }

  const stage = normalizedStatus.replace(/\s+\([^)]*\)$/, "");
  const stageLower = stage.toLowerCase();
  if (stageLower === "partially provisioned") {
    return sequence.indexOf("Provisioning");
  }
  if (stageLower === "validated" || stageLower === "activated" || stageLower === "completed" || stageLower === "activated & completed") {
    return sequence.indexOf("Provisioned");
  }
  return sequence.findIndex((option) => option.toLowerCase() === stageLower);
}

export function deriveVendorDigitalFulfillmentStatus(
  lines: Array<{ status: string; quantity: number | string }>,
): string {
  if (lines.length === 0) return "Pending";
  const active = lines.filter((line) => String(line.status || "").trim().toLowerCase() !== "cancelled");
  if (active.length === 0) return "Cancelled";
  const indices = active.map((line) => getVendorDigitalFulfillmentStatusIndex(String(line.status || "Pending").trim()));
  if (indices.every((index) => index >= 2)) return "Provisioned";
  if (indices.some((index) => index >= 1)) return "Provisioning";
  return "Pending";
}

/** The digital equivalent of shipment progress begins when the item is Provisioned. */
export function hasDigitalLicenseBeenProvisioned(
  status: string,
  quantity?: number | string,
): boolean {
  const currentIndex = getDigitalFulfillmentStatusIndex(status, quantity);
  const provisionedIndex = getDigitalFulfillmentStatusIndex("Provisioned", quantity);
  return provisionedIndex >= 0 && currentIndex >= provisionedIndex;
}
