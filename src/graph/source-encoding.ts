// SPDX-License-Identifier: MIT

/** The prefix is used only for modules that accept a UTF-16 byte-order mark. */
export function graphSourceDecoder(
  prefix: Uint8Array,
  utf16: boolean,
): TextDecoder {
  const encoding =
    utf16 && prefix[0] === 0xff && prefix[1] === 0xfe
      ? "utf-16le"
      : utf16 && prefix[0] === 0xfe && prefix[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
}

export const sourceEncodingError = (utf16: boolean): string =>
  `Unsupported source encoding: expected valid UTF-8${utf16 ? " or UTF-16 with a byte-order mark" : ""}`;
