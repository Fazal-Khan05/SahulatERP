import { describe, expect, it } from "vitest";
import { DEFAULT_ACCENT, DEFAULT_PRINT_SETTINGS, accentOf, contactLines, contrast, dominantColour, letterheadFor, numberLines, palette, paletteFor, printSettingsSchema } from "./rules";

const pixels = (...parts: [colour: [number, number, number, number], times: number][]) => parts.flatMap(([colour, times]) => Array.from({ length: times }, () => colour).flat());

describe("the colours of a document", () => {
  it("always gives text that can be read, whatever the colour", () => {
    const steps = ["00", "33", "66", "99", "cc", "ff"];
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const colours = palette(`#${r}${g}${b}`);
      expect(contrast(colours.fill, colours.on), colours.fill).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.ink, "#ffffff"), colours.fill).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.soft, "#111111"), colours.fill).toBeGreaterThanOrEqual(7);
    }
  });

  it("puts black on yellow and white on navy, and keeps the owner's colour as it is", () => {
    expect(palette("#ffde00")).toMatchObject({ fill: "#ffde00", on: "#000000" });
    expect(palette("#101a4d")).toMatchObject({ fill: "#101a4d", on: "#ffffff", ink: "#101a4d" });
    expect(palette("not a colour").fill).toBe(DEFAULT_ACCENT);
  });

  it("uses no colour in the Plain and Receipt templates", () => {
    expect(paletteFor("plain", "#ff0000")).toEqual(paletteFor("receipt", "#00ff00"));
    expect(paletteFor("plain", "#ff0000").fill).toBe("#ffffff");
    expect(letterheadFor("receipt")).toBe("plain");
  });

  it("takes the owner's colour, then the logo's, then the standard one", () => {
    expect(accentOf({ accent: "#111111", logoAccent: "#222222" })).toBe("#111111");
    expect(accentOf({ accent: null, logoAccent: "#222222" })).toBe("#222222");
    expect(accentOf(DEFAULT_PRINT_SETTINGS)).toBe(DEFAULT_ACCENT);
  });
});

describe("the colour of a logo", () => {
  it("finds the strongest colour among white, black, grey and see-through pixels", () => {
    expect(dominantColour(pixels([[255, 255, 255, 255], 500], [[20, 20, 20, 255], 200], [[130, 130, 130, 255], 90], [[0, 200, 0, 0], 400], [[200, 30, 30, 255], 60], [[30, 30, 200, 255], 20]))).toBe("#c81e1e");
  });

  it("finds none in a black, grey or empty picture, or in a few coloured specks", () => {
    expect(dominantColour(pixels([[0, 0, 0, 255], 50], [[250, 250, 250, 255], 50]))).toBeNull();
    expect(dominantColour([])).toBeNull();
    expect(dominantColour(pixels([[10, 10, 10, 255], 1000], [[255, 0, 0, 255], 5]))).toBeNull();
  });
});

describe("the lines of a letterhead", () => {
  it("leaves out what was not given", () => {
    const none = { address: null, phones: null, email: null, website: null, licenceNumber: null, ntn: null, strn: null };
    expect(contactLines(none)).toEqual([]);
    expect(numberLines(none)).toEqual([]);
    expect(contactLines({ address: "Shop 4\n\nMain Market", phones: "0300 0000000", email: null, website: "example.test" })).toEqual(["Shop 4", "Main Market", "0300 0000000", "example.test"]);
    expect(numberLines({ licenceNumber: "L-77", ntn: "1234567-8", strn: null })).toEqual(["Licence No. L-77", "NTN 1234567-8"]);
  });
});

describe("what the settings form may say", () => {
  const form = { address: "", phones: "", email: "", website: "", licenceNumber: "", bankDetails: "", terms: "", signatures: [], template: "modern", accent: "", logoAccent: "", showPreviousBalance: true };

  it("keeps nothing where nothing was typed, and tidies what was", () => {
    expect(printSettingsSchema.parse(form)).toMatchObject({ address: null, email: null, terms: null, accent: null, signatures: [] });
    const said = printSettingsSchema.parse({ ...form, address: "  Shop 4 \r\nMain Market\u0007 ", accent: " #C81E1E ", signatures: [{ name: " ", label: "" }, { name: "Asif", label: "Approved" }] });
    expect(said).toMatchObject({ address: "Shop 4\nMain Market", accent: "#c81e1e", signatures: [{ name: "Asif", label: "Approved" }] });
  });

  it.each([
    [{ email: "not an email" }, "Enter a valid email address, or leave it empty."],
    [{ terms: "x".repeat(1501) }, "Terms and conditions: use at most 1500 characters."],
    [{ bankDetails: "x\n".repeat(9) + "x" }, "Bank details: use at most 8 lines."],
    [{ accent: "red" }, "Choose a colour."],
    [{ template: "fancy" }, "Choose a template."],
  ])("refuses %j", (part, message) => {
    const parsed = printSettingsSchema.safeParse({ ...form, ...part });
    expect(parsed.success ? null : parsed.error.issues[0].message).toBe(message);
  });
});
