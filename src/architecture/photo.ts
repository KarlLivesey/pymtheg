// SPDX-License-Identifier: MIT
/** A picture as it is kept: known by its content and not by its name, and
 * written anew with only what is needed to show it. Whatever else its file has
 * is left out: where and with what it was taken, notes, a small copy of what it
 * showed before it was cut, a film behind it. Nothing is drawn again, so it
 * loses nothing that one sees, but its colour profile. */

export type PhotoKind = "png" | "jpg" | "webp";
export const photoType: Record<PhotoKind, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};
export interface Photo {
  kind: PhotoKind;
  width: number;
  height: number;
  bytes: Buffer;
}
const damaged = () => Error("The picture is damaged.");
/** The parts a file is made of. A picture has some thousand at most; one of
 * millions, each empty, only takes time and memory. */
const mostParts = 100_000;
const ascii = (bytes: Buffer, at: number, length: number) =>
  bytes.toString("latin1", at, at + length);

/** The picture, or none where these are no PNG, JPEG or WebP; damaged, it
 * throws. */
export function photoIn(bytes: Buffer): Photo | undefined {
  try {
    if (ascii(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") return png(bytes);
    if (bytes.length > 3 && bytes.readUIntBE(0, 3) === 0xffd8ff)
      return jpeg(bytes);
    if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP")
      return webp(bytes);
  } catch (error) {
    if (error instanceof RangeError) throw damaged();
    throw error;
  }
  return undefined;
}

/** The chunks that make the picture, or its film; the rest only tells of it. */
const pngShown =
  /^(IHDR|PLTE|IDAT|IEND|tRNS|gAMA|sRGB|sBIT|bKGD|pHYs|acTL|fcTL|fdAT)$/;
function png(bytes: Buffer): Photo {
  const kept = [bytes.subarray(0, 8)];
  for (let at = 8, parts = 0; ; ) {
    if (++parts > mostParts) throw damaged();
    const end = at + 12 + bytes.readUInt32BE(at),
      name = ascii(bytes, at + 4, 4);
    if (end > bytes.length) throw damaged();
    if (pngShown.test(name)) kept.push(bytes.subarray(at, end));
    at = end;
    if (name === "IEND") break;
  }
  return {
    kind: "png",
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bytes: Buffer.concat(kept),
  };
}

/** Which way up a camera held it, 1 to 8: without that it lies on its side. */
function turnedIn(exif: Buffer): number {
  if (ascii(exif, 0, 6) !== "Exif\0\0") return 1;
  const tiff = exif.subarray(6),
    isLittle = ascii(tiff, 0, 2) === "II";
  const short = (at: number) =>
    isLittle ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const first = isLittle ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let n = 0; n < short(first); n++) {
    const entry = first + 2 + n * 12;
    if (short(entry) === 0x0112) {
      const turned = short(entry + 8);
      return turned >= 1 && turned <= 8 ? turned : 1;
    }
  }
  return 1;
}
/** What says that, and nothing else. */
const turnedSegment = (turned: number) =>
  Buffer.concat([
    Buffer.from("ffe10022", "hex"),
    Buffer.from(
      "Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0",
      "latin1",
    ),
    Buffer.from([turned, 0, 0, 0, 0, 0, 0]),
  ]);
function jpeg(bytes: Buffer): Photo {
  const kept: Buffer[] = [];
  let width = 0,
    height = 0,
    turned = 1;
  for (let at = 2, parts = 0; ; ) {
    if (++parts > mostParts) throw damaged();
    if (bytes[at] !== 0xff) throw damaged();
    while (bytes[at + 1] === 0xff) at++;
    const marker = bytes.readUInt8(at + 1);
    if (marker === 0xd9) break;
    const end = at + 2 + bytes.readUInt16BE(at + 2);
    if (end > bytes.length) throw damaged();
    const isSize =
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSize) {
      height = bytes.readUInt16BE(at + 5);
      width = bytes.readUInt16BE(at + 7);
    }
    if (marker === 0xe1)
      try {
        turned = Math.max(turned, turnedIn(bytes.subarray(at + 4, end)));
      } catch (error) {
        // What it tells beside the picture is damaged, and is left out.
        if (!(error instanceof RangeError)) throw error;
      }
    let next = end;
    if (marker === 0xda)
      // The picture itself goes on to the next marker.
      while (
        bytes[next] !== 0xff ||
        /^(0|d[0-7])$/.test(bytes.readUInt8(next + 1).toString(16))
      )
        if (++next >= bytes.length) throw damaged();
    // Of the segments that programs add, only the one that says how the colours
    // are kept changes what one sees: Adobe's, which has 12 bytes.
    if (marker < 0xe0) kept.push(bytes.subarray(at, next));
    else if (
      marker === 0xee &&
      end >= at + 16 &&
      ascii(bytes, at + 4, 5) === "Adobe"
    )
      kept.push(
        Buffer.from("ffee000e", "hex"),
        bytes.subarray(at + 4, at + 16),
      );
    at = next;
  }
  if (!width || !height) throw damaged();
  return {
    kind: "jpg",
    // As it is seen: turned on its side, they change places.
    width: turned > 4 ? height : width,
    height: turned > 4 ? width : height,
    bytes: Buffer.concat([
      Buffer.from("ffd8", "hex"),
      ...(turned === 1 ? [] : [turnedSegment(turned)]),
      ...kept,
      Buffer.from("ffd9", "hex"),
    ]),
  };
}

function webp(bytes: Buffer): Photo {
  const kept: Buffer[] = [],
    end = 8 + bytes.readUInt32LE(4);
  if (end > bytes.length) throw damaged();
  let size: [number, number] | undefined;
  for (let at = 12, parts = 0; at < end; ) {
    if (++parts > mostParts) throw damaged();
    const name = ascii(bytes, at, 4),
      length = bytes.readUInt32LE(at + 4),
      next = at + 8 + length + (length % 2);
    if (at + 8 + length > end) throw damaged();
    const chunk = Buffer.from(bytes.subarray(at, next)),
      data = at + 8;
    if (name === "VP8X") {
      size = [
        bytes.readUIntLE(data + 4, 3) + 1,
        bytes.readUIntLE(data + 7, 3) + 1,
      ];
      // It says which others follow: no profile, no EXIF, no XMP.
      chunk[8]! &= ~0x2c;
    } else if (name === "VP8 ")
      size ??= [
        bytes.readUInt16LE(data + 6) & 0x3fff,
        bytes.readUInt16LE(data + 8) & 0x3fff,
      ];
    else if (name === "VP8L") {
      const bits = bytes.readUInt32LE(data + 1);
      size ??= [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    if (/^(VP8X|VP8 |VP8L|ALPH|ANIM|ANMF)$/.test(name)) kept.push(chunk);
    at = next;
  }
  if (!size) throw damaged();
  const head = Buffer.from("RIFF\0\0\0\0WEBP", "latin1"),
    all = Buffer.concat([head, ...kept]);
  all.writeUInt32LE(all.length - 8, 4);
  return { kind: "webp", width: size[0], height: size[1], bytes: all };
}
