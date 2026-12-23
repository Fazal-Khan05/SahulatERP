import { describe, expect, it } from "vitest";
import { checkPhoto, receiptKeeper } from "@/modules/delivery-receipts/rules";
import { julyStart, ledgerPeriods, seesWholeBalance } from "@/modules/recovery/rules";
import { fullPdfName, readFullPdfChoice } from "./rules";

const choice = (query: string) => {
  const { parts, period } = readFullPdfChoice(new URLSearchParams(query), "2026-12-23");
  return { parts: [...parts], ...period };
};

describe("what goes into the full PDF", () => {
  it("is everything, with this month's ledger, unless something else is asked for", () => {
    expect(choice("")).toEqual({ parts: ["invoice", "ledger", "receipt"], from: "2026-12-01", to: "2026-12-23" });
    expect(choice("part=receipt&part=invoice")).toMatchObject({ parts: ["invoice", "receipt"] });
    expect(choice("part=ledger&from=2026-07-01&to=2026-09-30")).toEqual({ parts: ["ledger"], from: "2026-07-01", to: "2026-09-30" });
    expect(choice("part=x")).toMatchObject({ parts: [] });
    expect(choice("from=nonsense&to=2026-02-30")).toMatchObject({ from: "2026-12-01", to: "2026-12-23" });
    // The wrong way round, the two dates change places.
    expect(choice("from=2026-12-20&to=2026-11-01")).toMatchObject({ from: "2026-11-01", to: "2026-12-20" });
  });
  it("is named after the invoice", () => expect(fullPdfName("SI-2627-00001.pdf")).toBe("SI-2627-00001-full.pdf"));
});

describe("the ledger", () => {
  it("is asked for by today, this month or the fiscal year", () => {
    expect(ledgerPeriods("2027-02-03", "2026-07-01").map((p) => `${p.from} ${p.to}`)).toEqual(["2027-02-03 2027-02-03", "2027-02-01 2027-02-03", "2026-07-01 2027-02-03"]);
    expect([julyStart("2026-06-30"), julyStart("2026-07-01"), julyStart("2027-01-15")]).toEqual(["2025-07-01", "2026-07-01", "2026-07-01"]);
  });
  it("is for those who see the whole of what customers owe", () => {
    const may = (role: Parameters<typeof seesWholeBalance>[0]["role"], branchIds: string[] | null = null) => seesWholeBalance({ role, branchIds });
    expect(["owner", "accountant", "auditor", "sales_manager", "recovery_officer"].every((role) => may(role as "owner"))).toBe(true);
    expect([may("salesperson"), may("warehouse_manager"), may("owner", ["b"]), may("sales_manager", ["b"])]).toEqual([false, false, false, false]);
  });
});

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
// The blocks of a JPEG 16 by 8, without a real picture in it: JFIF, start of frame, start of scan, data, end.
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 16, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0xff, 0xd9]);

describe("the signed receipt", () => {
  it("is a JPG or a PNG, read from its bytes", () => {
    expect(checkPhoto(JPEG)).toEqual({ ok: true, contentType: "image/jpeg" });
    expect(checkPhoto(Uint8Array.from([...JPEG, 1, 2, 3]))).toMatchObject({ ok: true });
    expect(checkPhoto(PNG)).toEqual({ ok: true, contentType: "image/png" });
    for (const bytes of ["%PDF-1.4", "RIFF0000WEBP", "hello"]) expect(checkPhoto(new TextEncoder().encode(bytes)), bytes).toEqual({ ok: false, reason: "Use a photo, JPG or PNG. A PDF is not taken here." });
    expect(checkPhoto(new Uint8Array(4 * 1024 * 1024 + 1))).toEqual({ ok: false, reason: "The photo must be 4 MB or smaller." });
  });
  it("is refused when it is cut short or damaged, which the PDF would leave blank", () => {
    const bad = { ok: false, reason: "This photo cannot be read. Take it again, or use another JPG or PNG." };
    for (const whole of [JPEG, PNG]) for (const length of [8, 24, whole.length - 3]) expect(checkPhoto(whole.slice(0, length)), `${length}`).toEqual(bad);
    expect(checkPhoto(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]))).toEqual(bad);
  });
  it("is kept with the delivery note, or with an invoice that has none", () => {
    const from = (kind: "order" | "delivery") => ({ id: "source", kind });
    expect(receiptKeeper({ id: "d", kind: "delivery", status: "submitted", source: from("order") })).toBe("d");
    expect(receiptKeeper({ id: "i", kind: "invoice", status: "submitted", source: from("delivery") })).toBe("source");
    expect(receiptKeeper({ id: "i", kind: "invoice", status: "submitted", source: from("order") })).toBe("i");
    expect(receiptKeeper({ id: "i", kind: "invoice", status: "submitted", source: null })).toBe("i");
    expect(receiptKeeper({ id: "i", kind: "invoice", status: "draft", source: null })).toBeNull();
    expect(receiptKeeper({ id: "o", kind: "order", status: "submitted", source: null })).toBeNull();
  });
});
