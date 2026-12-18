// SPDX-License-Identifier: MIT
/** Storage version 10 keeps plain strings and compressed byte strings in
 * the same column. A four-byte size lets a lazy document report its UTF-8
 * size without inflating it. The zlib stream includes its checksum. */
import { deflateSync, inflateSync } from "node:zlib";

export function packedText(text: string, level = 1): string | Buffer {
  // A very short text rarely covers even the frame and length header.
  if (text.length < 64) return text;
  const bytes = Buffer.from(text);
  const data = deflateSync(bytes, { level });
  if (data.length + 4 >= bytes.length) return text;
  const size = Buffer.allocUnsafe(4);
  size.writeUInt32LE(bytes.length);
  return Buffer.concat([size, data]);
}

export function packedSize(header: unknown) {
  if (!(header instanceof Uint8Array) || header.length !== 4)
    throw Error("Stored architecture document is corrupt");
  return Buffer.from(header).readUInt32LE();
}

export function unpackText(value: unknown, maxBytes: number): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) {
    const size = packedSize(value.subarray(0, 4));
    if (size > 0 && size <= maxBytes) {
      try {
        const bytes = inflateSync(value.subarray(4), { maxOutputLength: size });
        if (bytes.length === size) return bytes.toString("utf8");
      } catch {
        // A broken stream is a corrupt record, never an empty document.
      }
    }
  }
  throw Error("Stored architecture document is corrupt");
}
