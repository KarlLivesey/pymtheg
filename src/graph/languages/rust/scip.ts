// SPDX-License-Identifier: MIT
/**
 * C-43: a minimal reader for SCIP index files (protobuf, scip.proto): the
 * documents, their occurrences (range, symbol, roles) and the symbol strings
 * of rust-analyzer. No dependency.
 */

export interface ScipOccurrence {
  /** [startLine, startByte, endLine, endByte], UTF-8 bytes within lines.
   * A malformed local definition retains an invalid line for identity counting.
   */
  range: [number, number, number, number];
  symbol: string;
  /** Bit 1: a definition. */
  roles: number;
  /** In code the run's configuration switches off (toolchain-inactive.ts). */
  inactive?: true;
}
export interface ScipDocument {
  path: string;
  occurrences: ScipOccurrence[];
  /** SymbolInformation.Kind of the symbols it describes, locals left out. */
  kinds?: Map<string, number>;
  /** That code's ranges, in order. */
  inactive?: [number, number, number, number][];
}

interface Reader {
  readonly buf: Uint8Array;
  pos: number;
  readonly end: number;
}

function openReader(buf: Uint8Array, pos: number, end: number): Reader {
  return { buf, pos, end };
}

function varint(r: Reader): number {
  let result = 0;
  let shift = 0;
  for (;;) {
    if (r.pos >= r.end) throw Error("truncated SCIP varint");
    const b = r.buf[r.pos++]!;
    result += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return result;
    shift += 7;
    if (shift > 63) throw Error("malformed SCIP varint");
  }
}

/** Each field as [number, wire type, value or [start, end)]. */
function* fields(
  r: Reader,
): Generator<[number, number, number | [number, number]]> {
  while (r.pos < r.end) {
    const key = varint(r);
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) yield [field, wire, varint(r)];
    else if (wire === 2) {
      const len = varint(r);
      const start = r.pos;
      r.pos += len;
      if (r.pos > r.end) throw Error("truncated SCIP field");
      yield [field, wire, [start, start + len]];
    } else if (wire === 1) r.pos += 8;
    else if (wire === 5) r.pos += 4;
    else throw Error(`unsupported SCIP wire type ${wire}`);
  }
}

const decoder = new TextDecoder("utf-8");
const text = (buf: Uint8Array, [s, e]: [number, number]) =>
  decoder.decode(buf.subarray(s, e));

function occurrence(
  buf: Uint8Array,
  [s, e]: [number, number],
): ScipOccurrence | undefined {
  const r = openReader(buf, s, e);
  const range: number[] = [];
  let symbol = "";
  let roles = 0;
  for (const [f, w, v] of fields(r)) {
    if (f === 1) {
      if (w === 2) {
        const [a, b] = v as [number, number];
        const p = openReader(buf, a, b);
        while (p.pos < p.end) range.push(varint(p));
      } else range.push(v as number);
    } else if (f === 2 && w === 2) symbol = text(buf, v as [number, number]);
    else if (f === 3 && w === 0) roles = v as number;
  }
  // Three coordinates describe a single line. Four give both line numbers.
  if (range.length === 3)
    return {
      range: [range[0]!, range[1]!, range[0]!, range[2]!],
      symbol,
      roles,
    };
  if (range.length === 4)
    return {
      range: [range[0]!, range[1]!, range[2]!, range[3]!],
      symbol,
      roles,
    };
  // The join counts definitions for a local ID before checking their ranges.
  // Keep the ID and role without giving this definition a usable location.
  if ((roles & 1) !== 0 && symbol.startsWith("local "))
    return { range: [-1, 0, -1, 0], symbol, roles };
  return undefined;
}

/** A symbol's name and kind. */
function information(
  buf: Uint8Array,
  [s, e]: [number, number],
): [symbol: string, kind: number] {
  let symbol = "";
  let kind = 0;
  for (const [f, w, v] of fields(openReader(buf, s, e)))
    if (f === 1 && w === 2) symbol = text(buf, v as [number, number]);
    else if (f === 5 && w === 0) kind = v as number;
  return [symbol, kind];
}

/** The documents of a SCIP index (external symbol information is not read). */
export function readScip(buf: Uint8Array): ScipDocument[] {
  const top = openReader(buf, 0, buf.length);
  const documents: ScipDocument[] = [];
  for (const [f, w, v] of fields(top)) {
    if (f !== 2 || w !== 2) continue;
    const [s, e] = v as [number, number];
    const d = openReader(buf, s, e);
    const doc: ScipDocument = { path: "", occurrences: [] };
    for (const [g, gw, x] of fields(d)) {
      if (gw !== 2) continue;
      if (g === 1) doc.path = text(buf, x as [number, number]);
      else if (g === 2) {
        const o = occurrence(buf, x as [number, number]);
        if (o && o.symbol) doc.occurrences.push(o);
      } else if (g === 3) {
        const [symbol, kind] = information(buf, x as [number, number]);
        if (kind && !symbol.startsWith("local "))
          (doc.kinds ??= new Map()).set(symbol, kind);
      }
    }
    documents.push(doc);
  }
  return documents;
}

export type DescriptorKind =
  | "namespace"
  | "type"
  | "term"
  | "method"
  | "macro"
  | "meta"
  | "typeparam"
  | "param"
  | "?";
export interface ParsedSymbol {
  local: boolean;
  crate: string;
  version: string;
  path: string[];
  kinds: DescriptorKind[];
  last: string;
  /** Every descriptor and closing delimiter was consumed. Legacy decoding
   * remains available; new structural owner proofs require this flag. */
  descriptorsComplete?: boolean;
}

/** The kind each single-character descriptor suffix marks. */
const descriptorSuffixKinds = new Map<string, DescriptorKind>([
  ["/", "namespace"],
  ["#", "type"],
  [".", "term"],
  ["!", "macro"],
  [":", "meta"],
]);
/**
 * "rust-analyzer cargo core 1.98.1 option/Option#None." ->
 * { crate: "core", version: "1.98.1", path: [option, Option, None], kinds: [namespace, type, term] }
 */
export function parseSymbol(symbol: string): ParsedSymbol {
  if (symbol.startsWith("local "))
    return {
      local: true,
      crate: "",
      version: "",
      path: [],
      kinds: [],
      last: "",
    };
  const parts: string[] = [];
  let i = 0;
  for (let n = 0; n < 4; n++) {
    let token = "";
    while (i < symbol.length) {
      if (symbol[i] === " ") {
        if (symbol[i + 1] === " ") {
          token += " ";
          i += 2;
          continue;
        }
        break;
      }
      token += symbol[i++];
    }
    parts.push(token);
    i++;
  }
  const descriptors = symbol.slice(i);
  const path: string[] = [];
  const kinds: DescriptorKind[] = [];
  let j = 0;
  let complete = descriptors.length > 0;
  while (j < descriptors.length) {
    let name = "";
    if (descriptors[j] === "`") {
      let closed = false;
      j++;
      while (j < descriptors.length) {
        if (descriptors[j] === "`") {
          if (descriptors[j + 1] === "`") {
            name += "`";
            j += 2;
            continue;
          }
          j++;
          closed = true;
          break;
        }
        name += descriptors[j++];
      }
      if (!closed) complete = false;
    } else if (descriptors[j] === "[" || descriptors[j] === "(") {
      const close = descriptors[j] === "[" ? "]" : ")";
      const quoted = descriptors[j + 1] === "`";
      const k = quoted
        ? descriptors.indexOf("`" + close, j + 2) + 1
        : descriptors.indexOf(close, j);
      if (k <= j) {
        complete = false;
        break;
      }
      path.push(
        quoted
          ? descriptors.slice(j + 2, k - 1).replace(/``/g, "`")
          : descriptors.slice(j + 1, k),
      );
      kinds.push(descriptors[j] === "[" ? "typeparam" : "param");
      j = k + 1;
      continue;
    } else
      while (j < descriptors.length && /[A-Za-z0-9_$+-]/.test(descriptors[j]!))
        name += descriptors[j++];
    if (!name) complete = false;
    const c = descriptors[j];
    const suffixKind =
      c === undefined ? undefined : descriptorSuffixKinds.get(c);
    if (suffixKind) {
      kinds.push(suffixKind);
      j++;
    } else if (c === "(") {
      const k = descriptors.indexOf(").", j);
      // A method disambiguator is empty or one ordinary/escaped name;
      // scanning to a later `).` must not hide an unfinished descriptor.
      if (
        k < 0 ||
        !/^(?:[A-Za-z0-9_$+-]*|`(?:[^`]|``)*`)$/.test(
          descriptors.slice(j + 1, k),
        )
      )
        complete = false;
      kinds.push("method");
      j = k < 0 ? descriptors.length : k + 2;
    } else {
      complete = false;
      kinds.push("?");
      j++;
    }
    path.push(name);
  }
  return {
    local: false,
    crate: parts[2] ?? "",
    version: parts[3] ?? "",
    path,
    kinds,
    last: path[path.length - 1] ?? "",
    descriptorsComplete: complete && j === descriptors.length,
  };
}
