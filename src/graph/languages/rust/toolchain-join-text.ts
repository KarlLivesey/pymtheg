// SPDX-License-Identifier: MIT
/** One SCIP file view: UTF-16 <-> UTF-8 offsets and byte-range occurrences. */

/** One file's text with UTF-16 <-> UTF-8 conversion. */
export interface FileText {
  readonly text: string;
  /** Byte offset of each line start. */
  readonly lines: number[];
  /** UTF-16 index -> byte offset, or null when the text is ASCII. */
  readonly units: Int32Array | null;
  readonly length: number;
}

export function openFileText(text: string): FileText {
  let ascii = true;
  for (let i = 0; i < text.length; i++)
    if (text.charCodeAt(i) >= 0x80) {
      ascii = false;
      break;
    }
  let units: Int32Array | null = null;
  let length: number;
  if (!ascii) {
    units = new Int32Array(text.length + 1);
    let b = 0;
    for (let i = 0; i < text.length; i++) {
      units[i] = b;
      const c = text.charCodeAt(i);
      if (c < 0x80) b += 1;
      else if (c < 0x800) b += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
        b += 4;
        units[++i] = b;
      } else b += 3;
    }
    units[text.length] = b;
    length = b;
  } else length = text.length;
  const file: FileText = { text, lines: [0], units, length };
  for (let i = 0; i < text.length; i++)
    if (text.charCodeAt(i) === 10) file.lines.push(textByte(file, i + 1));
  return file;
}

export function textByte(file: FileText, unit: number): number {
  return file.units
    ? file.units[Math.max(0, Math.min(unit, file.units.length - 1))]!
    : unit;
}

/** The UTF-16 index of a byte offset (the first unit at or after it). */
export function textUnit(file: FileText, byte: number): number {
  const units = file.units;
  if (!units) return byte;
  let lo = 0;
  let hi = units.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (units[mid]! < byte) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Absolute byte offset of a SCIP (line, byte column), or -1 outside the text. */
export function textOffset(
  file: FileText,
  line: number,
  column: number,
  exact = false,
): number {
  const lines = file.lines;
  if (
    line < 0 ||
    line >= lines.length ||
    (exact && !Number.isSafeInteger(line))
  )
    return -1;
  const at = lines[line]! + column;
  if (
    exact &&
    (!Number.isSafeInteger(column) ||
      column < 0 ||
      at >= (lines[line + 1] ?? file.length + 1) ||
      textByte(file, textUnit(file, at)) !== at)
  )
    return -1;
  return at > file.length ? -1 : at;
}

export function textSlice(
  file: FileText,
  startByte: number,
  endByte: number,
): string {
  return file.text.slice(textUnit(file, startByte), textUnit(file, endByte));
}

export function textLineAt(file: FileText, unit: number): string {
  const text = file.text;
  const start = text.lastIndexOf("\n", unit - 1) + 1;
  const end = text.indexOf("\n", unit);
  return text.slice(start, end < 0 ? text.length : end);
}

export interface Occurrence {
  s: number;
  e: number;
  key: string;
  symbol: string;
  def: boolean;
  /** In code the run's configuration switches off. */
  inactive?: true;
}
