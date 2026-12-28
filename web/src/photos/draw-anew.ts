// SPDX-License-Identifier: MIT
// A picture somebody chose, as Studio sends it: drawn anew, so that nothing
// but what one sees goes along, and small enough to be kept.

/** Drawn and not sent yet. */
export interface ChosenPhoto {
  /** `data:image/webp;base64,…`: shown and sent as it is. */
  url: string;
  width: number;
  height: number;
  /** What it weighs as it is kept. */
  bytes: number;
}
const mostWide = 2000,
  /** A page in full can be very long; no canvas is longer in every browser. */
  mostHigh = 8000,
  quality = 0.9;

/** Refuses what the browser cannot read, in a sentence for beside the field. */
export async function drawnAnew(file: File): Promise<ChosenPhoto> {
  const name = file.name ? `“${file.name}”` : "This picture";
  // It can hold a program, and some browsers would draw it.
  if (/svg/i.test(file.type))
    throw Error(`${name} is a drawing in SVG. A PNG or a photo of it will do.`);
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file);
  } catch {
    throw Error(`${name} is no picture that this browser can read.`);
  }
  try {
    const scale = Math.min(
        1,
        mostWide / picture.width,
        mostHigh / picture.height,
      ),
      canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const pen = canvas.getContext("2d");
    if (!pen) throw Error(`${name} could not be drawn.`);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL("image/webp", quality);
    // Another kind came back: this browser writes no WebP. A JPEG has nothing
    // to see through, which would be black.
    if (!url.startsWith("data:image/webp")) {
      pen.globalCompositeOperation = "destination-over";
      pen.fillStyle = "#fff";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      url = canvas.toDataURL("image/jpeg", quality);
    }
    const { width, height } = canvas,
      letters = url.length - url.indexOf(",") - 1;
    return { url, width, height, bytes: Math.floor((letters * 3) / 4) };
  } finally {
    picture.close();
  }
}
/** `143 KB`, `4.2 MB`. */
export const weightOf = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;
