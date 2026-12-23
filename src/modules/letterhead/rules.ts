import { z } from "zod";

// Pure rules for what a company prints on its documents and how it looks. No I/O; used by the
// server, by the PDF and in the browser (the live preview in Settings).

// ── the look ────────────────────────────────────────────────────────────────────────────────────

export const TEMPLATES = ["classic", "modern", "plain", "receipt"] as const;
export type Template = (typeof TEMPLATES)[number];
export const DEFAULT_TEMPLATE: Template = "modern";
export const TEMPLATE_LABELS: Record<Template, { name: string; about: string }> = {
  modern: { name: "Modern", about: "Clean, with your colour." },
  classic: { name: "Classic", about: "A bordered table, bank details and a balance box." },
  plain: { name: "Plain", about: "Black and white, light on ink." },
  receipt: { name: "Receipt", about: "80 mm wide, for a counter printer." },
};
export const isTemplate = (value: unknown): value is Template => typeof value === "string" && (TEMPLATES as readonly string[]).includes(value);

/** The app's own indigo: what a company has until its logo or its owner gives another. */
export const DEFAULT_ACCENT = "#4f46e5";
const HEX = /^#[0-9a-f]{6}$/;
export const isColour = (value: unknown): value is string => typeof value === "string" && HEX.test(value);

type Rgb = [number, number, number];
const rgbOf = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const hexOf = (rgb: Rgb): string => `#${rgb.map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, "0")).join("")}`;
const mix = (rgb: Rgb, other: Rgb, share: number): Rgb => rgb.map((part, i) => part * (1 - share) + other[i] * share) as Rgb;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/** How light a colour is, 0 to 1 (WCAG relative luminance). */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((part) => {
    const share = part / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast between two colours, 1 to 21 (WCAG). 4.5 is enough for ordinary text. */
export function contrast(a: string, b: string): number {
  const [high, low] = [luminance(rgbOf(a)), luminance(rgbOf(b))].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

export type Palette = {
  /** Behind a heading row or a box. */
  fill: string;
  /** Text on `fill`: black or white, whichever reads better (always 4.5 or more). */
  on: string;
  /** The colour as text on white, darkened as far as it needs to be read. */
  ink: string;
  /** A light tint for a shaded box, with black text on it. */
  soft: string;
  /** Lines and borders. */
  line: string;
};

/** Every shade a document uses, worked out from the one colour the company has. */
export function palette(accent: string): Palette {
  const rgb = rgbOf(isColour(accent) ? accent : DEFAULT_ACCENT);
  const fill = hexOf(rgb);
  let ink = rgb;
  while (contrast(hexOf(ink), "#ffffff") < 4.5) ink = mix(ink, BLACK, 0.08);
  return { fill, on: contrast(fill, "#ffffff") >= contrast(fill, "#000000") ? "#ffffff" : "#000000", ink: hexOf(ink), soft: hexOf(mix(rgb, WHITE, 0.9)), line: hexOf(mix(rgb, WHITE, 0.6)) };
}

/** For the Plain and Receipt templates: no colour and nothing filled. */
export const PLAIN_PALETTE: Palette = { fill: "#ffffff", on: "#000000", ink: "#000000", soft: "#ffffff", line: "#8a8a8a" };

export const paletteFor = (template: Template, accent: string): Palette => (template === "plain" || template === "receipt" ? PLAIN_PALETTE : palette(accent));

/**
 * The colour a logo is mostly made of, from its pixels (red, green, blue, alpha, one after the
 * other, as a canvas gives them). See-through, white, black and grey pixels do not count; of the
 * rest, the strongest family of like colours wins and its average is given. Null when the logo
 * has no colour to speak of.
 */
export function dominantColour(pixels: ArrayLike<number>): string | null {
  const families = new Map<number, { weight: number; sum: Rgb }>();
  let seen = 0;
  let coloured = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    seen += 1;
    const rgb: Rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const high = Math.max(...rgb);
    const low = Math.min(...rgb);
    const spread = high - low;
    if (high < 40 || spread < 40 || spread / high < 0.2) continue;
    coloured += 1;
    const [r, g, b] = rgb;
    const turn = high === r ? ((g - b) / spread + 6) % 6 : high === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
    const family = Math.round(turn * 4) % 24;
    const weight = spread / 255;
    const entry = families.get(family) ?? { weight: 0, sum: [0, 0, 0] };
    entry.weight += weight;
    entry.sum = entry.sum.map((part, at) => part + rgb[at] * weight) as Rgb;
    families.set(family, entry);
  }
  // A few coloured specks at the edge of a black logo are not its colour.
  if (coloured === 0 || coloured < seen * 0.02) return null;
  const strongest = [...families.values()].reduce((best, entry) => (entry.weight > best.weight ? entry : best));
  return hexOf(strongest.sum.map((part) => part / strongest.weight) as Rgb);
}

// ── what is printed ─────────────────────────────────────────────────────────────────────────────

export type SignatureLine = { name: string; label: string };
export const MAX_SIGNATURES = 3;
export const PICTURE_MAX_BYTES = 256 * 1024;

/** The details an owner types in Settings. Null where nothing was given. */
export type CompanyDetails = {
  address: string | null;
  phones: string | null;
  email: string | null;
  website: string | null;
  licenceNumber: string | null;
  bankDetails: string | null;
  terms: string | null;
  signatures: SignatureLine[];
};

export type PrintSettings = CompanyDetails & {
  template: Template;
  /** The colour the owner chose, or null to follow the logo. */
  accent: string | null;
  /** The colour found in the logo, or null. */
  logoAccent: string | null;
  showPreviousBalance: boolean;
  /** Where the second picture is served, or null when there is none. */
  pictureUrl: string | null;
};

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  address: null,
  phones: null,
  email: null,
  website: null,
  licenceNumber: null,
  bankDetails: null,
  terms: null,
  signatures: [],
  template: DEFAULT_TEMPLATE,
  accent: null,
  logoAccent: null,
  showPreviousBalance: true,
  pictureUrl: null,
};

export const accentOf = (settings: Pick<PrintSettings, "accent" | "logoAccent">): string => settings.accent ?? settings.logoAccent ?? DEFAULT_ACCENT;

/** What the top of every printed document says about the company. The pictures are given beside it: by address for a page, as bytes for a PDF. */
export type Letterhead = {
  companyName: string;
  /** What the company calls the product. */
  productName: string;
  address: string | null;
  phones: string | null;
  email: string | null;
  website: string | null;
  licenceNumber: string | null;
  ntn: string | null;
  strn: string | null;
  template: Template;
  accent: string;
};

/** The lines that say how to reach the company: its address as typed, then phones, then email and website. */
export function contactLines(letterhead: Pick<Letterhead, "address" | "phones" | "email" | "website">): string[] {
  const online = [letterhead.email, letterhead.website].filter(Boolean).join("  |  ");
  return [...(letterhead.address?.split("\n") ?? []), letterhead.phones ?? "", online].map((line) => line.trim()).filter((line) => line !== "");
}

/** The company's numbers, each with its name. */
export function numberLines(letterhead: Pick<Letterhead, "licenceNumber" | "ntn" | "strn">): string[] {
  return [
    letterhead.licenceNumber ? `Licence No. ${letterhead.licenceNumber}` : "",
    letterhead.ntn ? `NTN ${letterhead.ntn}` : "",
    letterhead.strn ? `STRN ${letterhead.strn}` : "",
  ].filter((line) => line !== "");
}

/** Which letterhead goes with a template. A till roll's is for the roll only: the same company's statement is on A4. */
export const letterheadFor = (template: Template): "classic" | "modern" | "plain" => (template === "receipt" ? "plain" : template);

// ── what the settings form may say ──────────────────────────────────────────────────────────────

/** Control characters out, line ends as one character; on one line, or as many as were typed. */
const tidy = (lines: boolean) => (value: string) =>
  (lines ? value.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n]/gu, " ") : value.replace(/\p{Cc}/gu, " "))
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
const orNull = (value: string) => (value === "" ? null : value);

const oneLine = (what: string, max: number) => z.string().transform(tidy(false)).pipe(z.string().max(max, `${what}: use at most ${max} characters.`)).transform(orNull);
const manyLines = (what: string, max: number, maxLines: number) =>
  z
    .string()
    .transform(tidy(true))
    .pipe(
      z
        .string()
        .max(max, `${what}: use at most ${max} characters.`)
        .refine((value) => value.split("\n").length <= maxLines, `${what}: use at most ${maxLines} lines.`),
    )
    .transform(orNull);
const colour = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .refine((value) => value === "" || HEX.test(value), "Choose a colour.")
  .transform(orNull);

export const printSettingsSchema = z.object({
  address: manyLines("Address", 300, 4),
  phones: oneLine("Phone numbers", 120),
  email: oneLine("Email", 120).refine((value) => value === null || z.email().safeParse(value).success, "Enter a valid email address, or leave it empty."),
  website: oneLine("Website", 120),
  licenceNumber: oneLine("Licence number", 60),
  bankDetails: manyLines("Bank details", 600, 8),
  terms: manyLines("Terms and conditions", 1500, 20),
  signatures: z
    .array(z.object({ name: z.string().transform(tidy(false)).pipe(z.string().max(60, "Signature name: use at most 60 characters.")), label: z.string().transform(tidy(false)).pipe(z.string().max(40, "Signature label: use at most 40 characters.")) }))
    .max(MAX_SIGNATURES, `Use at most ${MAX_SIGNATURES} signature lines.`)
    .transform((lines) => lines.filter((line) => line.name !== "" || line.label !== "")),
  template: z.enum(TEMPLATES, "Choose a template."),
  accent: colour,
  logoAccent: colour,
  showPreviousBalance: z.boolean(),
});
