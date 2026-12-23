import { checkFile, type FileType } from "@/modules/files/rules";
import type { SalesDocument } from "@/modules/sales/queries";

// Pure rules for the photo of a signed delivery receipt. No I/O.

/** What is taken: the PDF joins the photo to the invoice, and it can draw these two only. */
export const PHOTO_TYPES = ["image/jpeg", "image/png"] as const satisfies readonly FileType[];
export type PhotoType = (typeof PHOTO_TYPES)[number];

/** How a photo is made smaller in the browser: enough to read a stamp and a signature, and light enough to send. */
export const PHOTO_LONGER_SIDE = 1600;

const NOT_A_PHOTO = "Use a photo, JPG or PNG. A PDF is not taken here.";

const has = (bytes: Uint8Array, at: number, signature: readonly number[]) => signature.every((byte, i) => bytes[at + i] === byte);

/**
 * Whether a JPG or PNG is whole enough to be drawn: it says how large the picture is, and it was
 * not cut short. The PDF leaves out a picture it cannot read without a word, so one is refused here.
 */
function isWhole(bytes: Uint8Array, type: PhotoType): boolean {
  const two = (at: number) => bytes[at] * 256 + bytes[at + 1];
  if (type === "image/png") {
    // The size is in the first block, IHDR; the last block is IEND.
    const sized = has(bytes, 12, [0x49, 0x48, 0x44, 0x52]) && two(16) + two(18) > 0 && two(20) + two(22) > 0;
    return sized && has(bytes, bytes.length - 8, [0x49, 0x45, 0x4e, 0x44]);
  }
  // A JPEG is a row of blocks, each with its length, up to the picture itself; the size is in the
  // "start of frame" block, and the picture ends with ff d9, after which some phones add their own.
  let sized = false;
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) sized = two(at + 5) > 0 && two(at + 7) > 0;
    if (marker === 0xda) break;
    at += 2 + two(at + 2);
  }
  return sized && bytes[at + 1] === 0xda && bytes.lastIndexOf(0xd9) > at && has(bytes, bytes.lastIndexOf(0xd9) - 1, [0xff]);
}

/** Accepts a photo by its contents and size, never by its name or the type the browser claims. */
export function checkPhoto(bytes: Uint8Array): { ok: true; contentType: PhotoType } | { ok: false; reason: string } {
  if (bytes.length === 0) return { ok: false, reason: "Choose the photo of the signed receipt." };
  const checked = checkFile(bytes);
  if (!checked.ok) return { ok: false, reason: checked.reason.startsWith("Use a PDF") ? NOT_A_PHOTO : checked.reason.replace("The file", "The photo") };
  const photo = PHOTO_TYPES.find((type) => type === checked.contentType);
  if (!photo) return { ok: false, reason: NOT_A_PHOTO };
  return isWhole(bytes, photo) ? { ok: true, contentType: photo } : { ok: false, reason: "This photo cannot be read. Take it again, or use another JPG or PNG." };
}

/**
 * Which document keeps the photo: the delivery note; or for an invoice, the delivery note it was
 * made from, and the invoice itself where the goods left on it. Null for anything not posted.
 */
export function receiptKeeper(document: Pick<SalesDocument, "id" | "kind" | "status"> & { source: Pick<NonNullable<SalesDocument["source"]>, "id" | "kind"> | null }): string | null {
  if (document.kind === "delivery") return document.status === "draft" ? null : document.id;
  if (document.kind !== "invoice" || document.status !== "submitted") return null;
  return document.source?.kind === "delivery" ? document.source.id : document.id;
}
