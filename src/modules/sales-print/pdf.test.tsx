import { describe, expect, it } from "vitest";
import { pdfText } from "@/lib/pdf-text";
import { DEFAULT_PRINT_SETTINGS, TEMPLATES, type Letterhead, type PrintSettings, type Template } from "@/modules/letterhead/rules";
import { renderSalesPdf } from "./pdf";
import type { PrintableDocument } from "./queries";
import { sampleInvoice } from "./sample";
import { printView, viewForPdf } from "./view";

// The smallest PNG there is: one transparent pixel.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const png = { bytes: PNG, contentType: "image/png" };
const URDU = "بریک پیڈ";

const letterhead = (template: Template, more: Partial<Letterhead> = {}): Letterhead => ({ companyName: "Test Traders", productName: "SahulatERP", address: null, phones: null, email: null, website: null, licenceNumber: null, ntn: null, strn: null, template, accent: "#c81e1e", ...more });
const FULL: Partial<Letterhead> = { address: "Shop 4, Main Market\nLahore", phones: "0300 0000000, 042 0000000", email: "sales@example.test", website: "example.test", licenceNumber: "L-77", ntn: "1234567-8", strn: "1234567890123" };
const DETAILS: PrintSettings = { ...DEFAULT_PRINT_SETTINGS, bankDetails: "Sample Bank\nTest Traders\n0000 0000 0000", terms: "Goods once sold are not taken back.", signatures: [{ name: "Asif", label: "Review 01" }, { name: "", label: "Review 02" }, { name: "Bilal", label: "Approved" }] };

/** The sample with as many lines as asked for, and its texts changed. */
function document(lines: number, change: (line: PrintableDocument["document"]["lines"][number], at: number) => object = () => ({}), taxRate: string | null = "18"): PrintableDocument {
  const sample = sampleInvoice(taxRate);
  return { ...sample, document: { ...sample.document, lines: Array.from({ length: lines }, (_, at) => ({ ...sample.document.lines[at % 3], ...change(sample.document.lines[at % 3], at) })) } };
}
const draw = (template: Template, printable: PrintableDocument, settings = DETAILS, more: Partial<Letterhead> = FULL, pictures = { logo: png as typeof png | null, picture: png as typeof png | null }) =>
  renderSalesPdf({ view: viewForPdf(printView(printable, settings), printable.document.lines.map((line) => line.itemCode)), letterhead: letterhead(template, more), pictures, printedAt: new Date("2026-11-14T10:00:00Z") });
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const pages = (bytes: Uint8Array) => (text(bytes).match(/\/Type \/Page\b/g) ?? []).length;
const box = (bytes: Uint8Array) => (text(bytes).match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/) ?? []).slice(1).map(Number);

describe.each(TEMPLATES)("the PDF of a sales document, %s", (template) => {
  it("is a PDF, titled with the document's number, with the logo drawn in it", async () => {
    const bytes = await draw(template, document(3));
    expect(text(bytes.slice(0, 5))).toBe("%PDF-");
    expect(text(bytes)).toContain("(Sales tax invoice SI-2627-00042)");
    expect(text(bytes)).toContain("/Subtype /Image");
    expect(pages(bytes)).toBe(1);
  });

  it("is made with nothing but a name, and without a logo it cannot draw", async () => {
    const bytes = await draw(template, document(1, undefined, null), DEFAULT_PRINT_SETTINGS, {}, { logo: { ...png, contentType: "image/webp" }, picture: null });
    expect(text(bytes.slice(0, 5))).toBe("%PDF-");
    expect(text(bytes)).not.toContain("/Subtype /Image");
  });

  it("takes long names, 40 lines and Urdu", async () => {
    const printable = document(40, (_, at) => ({ description: at % 4 === 0 ? URDU : at % 4 === 1 ? "x".repeat(200) : "A long product name that goes on, ".repeat(5) }));
    printable.buyer = { ...printable.buyer, name: `${URDU} ${"Very Long Customer Name ".repeat(5)}`.slice(0, 120), address: URDU };
    const bytes = await draw(template, printable, DETAILS, { ...FULL, companyName: `Test ${"Traders and Importers ".repeat(5)}`.slice(0, 120), address: URDU });
    expect(text(bytes.slice(0, 5))).toBe("%PDF-");
    if (template === "receipt") {
      // A till roll is one page, 80 mm wide and as long as it has to be.
      expect(pages(bytes)).toBe(1);
      expect(box(bytes)[0]).toBeCloseTo(226.77, 1);
      expect(box(bytes)[1]).toBeGreaterThan(1500);
    } else expect(pages(bytes)).toBeGreaterThan(1);
  });
});

describe("text for the PDF", () => {
  it("leaves out letters the font does not have, and says something where nothing is left", () => {
    expect(pdfText("Brake pad – 70cc, ½ dozen €5")).toBe("Brake pad – 70cc, ½ dozen €5");
    expect(pdfText(`Brake pad (${URDU}) front`)).toBe("Brake pad ( ) front");
    expect(pdfText(URDU)).toBe("-");
    expect(pdfText(`(${URDU}, ${URDU})`, "BP-100")).toBe("BP-100");
  });

  it("names a product written only in Urdu by its code", () => {
    const printable = document(1, () => ({ description: URDU }));
    const view = viewForPdf(printView(printable, DETAILS), ["BP-100"]);
    expect(view.classic.rows[0][1]).toBe("BP-100");
    expect(view.receipt[0].name).toBe("BP-100");
  });
});
