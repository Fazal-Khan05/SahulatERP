// The PDF's built-in font has the letters of Western Europe (Windows-1252) and no others.
const OUTSIDE_FONT = /[^\n\x20-\x7e\xa0-\xff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]+/gu;

/**
 * Text as the PDF can draw it. Urdu, and anything else the font lacks, would come out as
 * scribble over its neighbours, so it is left out; where nothing is left, `instead` stands for it.
 */
export function pdfText(text: string, instead = "-"): string {
  if (text.search(OUTSIDE_FONT) === -1) return text;
  const kept = text.replace(OUTSIDE_FONT, " ").replace(/ {2,}/g, " ").trim();
  // Brackets or commas left with nothing between them say nothing.
  return /[\p{L}\p{N}]/u.test(kept) ? kept : instead;
}
