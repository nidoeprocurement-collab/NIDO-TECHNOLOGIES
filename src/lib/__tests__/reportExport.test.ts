import { describe, expect, it } from "vitest";
import readXlsxFile from "read-excel-file/node";
import { createReportExportAttachment, reportDataToCsv } from "@/lib/reportExport";

describe("report export headers", () => {
  it("adds the selected entity to CSV report headers", () => {
    const csv = reportDataToCsv(
      [{ key: "clientName", label: "Client Name" }],
      [{ clientName: "Acme Industries" }],
      ["Client Contracts Report — Acme Industries", "Client: Acme Industries"],
    );

    expect(csv.split("\r\n").slice(0, 4)).toEqual([
      "Client Contracts Report — Acme Industries",
      "Client: Acme Industries",
      "",
      "Client Name",
    ]);
  });

  it("adds the selected entity to downloaded Excel report headers", async () => {
    const attachment = await createReportExportAttachment(
      "Excel",
      "Client Contracts Report — Acme Industries",
      [{ key: "clientName", label: "Client Name" }],
      [{ clientName: "Acme Industries" }],
      { headerContext: ["Client: Acme Industries"] },
    );
    const bytes = Uint8Array.from(atob(attachment.content), (c) => c.charCodeAt(0));
    const parsed = await readXlsxFile(Buffer.from(bytes));
    const rows =
      Array.isArray(parsed) && parsed[0] && !Array.isArray(parsed[0]) && typeof parsed[0] === "object" && "data" in parsed[0]
        ? (parsed[0] as { data: unknown[][] }).data
        : parsed;

    expect(rows[0]?.[0]).toBe("Client Contracts Report — Acme Industries");
    expect(rows[1]?.[0]).toBe("Client: Acme Industries");
    expect(rows[3]?.[0]).toBe("Client Name");
    expect(rows[4]?.[0]).toBe("Acme Industries");
  });
});
