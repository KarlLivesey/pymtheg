// SPDX-License-Identifier: MIT
/** One SCIP file view: UTF-16 <-> UTF-8 offsets and byte-range occurrences. */

/** One file's text with UTF-16 <-> UTF-8 conversion. */
export class FileText {
  /** Byte offset of each line start. */
  readonly lines: number[] = [0];
  /** UTF-16 index -> byte offset, or null when the text is ASCII. */
  private readonly units: Int32Array | null = null;
  private readonly length: number;
  constructor(readonly text: string) {
    let ascii = true;
    for (let i = 0; i < text.length; i++)
      if (text.charCodeAt(i) >= 0x80) {
        ascii = false;
        break;
      }
    if (!ascii) {
      const units = new Int32Array(text.length + 1);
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
      this.units = units;
      this.length = b;
    } else this.length = text.length;
    for (let i = 0; i < text.length; i++)
      if (text.charCodeAt(i) === 10) this.lines.push(this.byte(i + 1));
  }
  byte(unit: number): number {
    return this.units
      ? this.units[Math.max(0, Math.min(unit, this.units.length - 1))]!
      : unit;
  }
  /** The UTF-16 index of a byte offset (the first unit at or after it). */
  unit(byte: number): number {
    if (!this.units) return byte;
    let lo = 0;
    let hi = this.units.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.units[mid]! < byte) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  /** Absolute byte offset of a SCIP (line, byte column), or -1 outside the text. */
  offset(line: number, column: number, exact = false): number {
    if (
      line < 0 ||
      line >= this.lines.length ||
      (exact && !Number.isSafeInteger(line))
    )
      return -1;
    const at = this.lines[line]! + column;
    if (
      exact &&
      (!Number.isSafeInteger(column) ||
        column < 0 ||
        at >= (this.lines[line + 1] ?? this.length + 1) ||
        this.byte(this.unit(at)) !== at)
    )
      return -1;
    return at > this.length ? -1 : at;
  }
  slice(startByte: number, endByte: number): string {
    return this.text.slice(this.unit(startByte), this.unit(endByte));
  }
  lineAt(unit: number): string {
    const start = this.text.lastIndexOf("\n", unit - 1) + 1;
    const end = this.text.indexOf("\n", unit);
    return this.text.slice(start, end < 0 ? this.text.length : end);
  }
}

export interface Occurrence {
  s: number;
  e: number;
  key: string;
  symbol: string;
  def: boolean;
}
