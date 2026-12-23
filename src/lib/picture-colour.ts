import { dominantColour } from "@/modules/letterhead/rules";

/**
 * The colour a picture is mostly made of, read in the browser by drawing it small on a canvas.
 * `address` is a page's own address or a chosen file's object URL. Null when the picture has no
 * colour to speak of, or cannot be read.
 */
export async function pictureColour(address: string): Promise<string | null> {
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const pen = canvas.getContext("2d", { willReadFrequently: true });
    if (!pen) return null;
    pen.drawImage(image, 0, 0, 96, 96);
    return dominantColour(pen.getImageData(0, 0, 96, 96).data);
  } catch {
    return null;
  }
}
