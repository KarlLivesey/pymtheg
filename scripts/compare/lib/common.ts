// SPDX-License-Identifier: MIT
// Shared helpers for the tool-comparison adapters (SW-2).

import { closeSync, openSync, readSync, renameSync, writeSync } from "node:fs";
//
// The normalised shape every adapter writes:
//
//   symbol: { file, line, kind, name, container? }
//   edge:   { kind, class, from: { file, line, symbol, container?, declLine? },
//             to: { file?, line?, symbol, container?, external? },
//             certainty?, set? }
//
// `from.line` is the line the link is written on (the call site); `from.declLine`
// is the declaration line of the symbol that contains it. `to.line` is the
// declaration line of the target. A file-level source has `symbol: ""`.
// `certainty` keeps each tool's own wording; nothing is upgraded or flattened.
// Lines are 1-based. Paths are POSIX and relative to the repository root.

/** One end of a normalised edge. */
export type End = {
  file?: string | undefined;
  line?: number | undefined;
  symbol: string;
  container?: string | undefined;
  kind?: string | undefined;
  declLine?: number | undefined;
  noSite?: boolean | undefined;
  siteFile?: string | undefined;
  external?: boolean | undefined;
  unresolved?: boolean | undefined;
  unit?: string | undefined;
  written?: string | undefined;
};
/** A Pymtheg candidate set one edge belongs to. */
export type CandidateSet = {
  id: string;
  size: number;
  open: boolean;
  reason?: string;
};
export type NormEdge = {
  id?: string;
  kind: string;
  class: string;
  from: End & { file: string };
  to: End;
  certainty?: string | undefined;
  set?: CandidateSet;
  reason?: string;
  context?: unknown;
};
export type NormSymbol = {
  file: string;
  line: number;
  kind: string;
  name: string;
  container?: string;
};
/** One entry of a repository list (the `sweep/repos.json` format). */
export type Repo = {
  id: string;
  language: string;
  url: string;
  commit: string;
  exclude?: string[];
};
/** One tool's normalised output. */
export type Normalised = {
  tool?: string;
  files?: string[];
  fileStatus?: Record<string, string>;
  failedFiles?: string[];
  symbols: NormSymbol[];
  edges: NormEdge[];
  notes?: Record<string, unknown>;
};

/**
 * Repository ids may be `owner/name` (the `sweep/repos.json` form); results
 * and clones live in one folder per id, with `/` written as `__`.
 */
export const REPO_ID =
  /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/;
export const repoDir = (id: string) => id.replace(/\//g, "__");

/** Source files the comparison covers (the three languages Pymtheg supports). */
export const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|go|rs)$/;

export const isSourceFile = (file: unknown) =>
  typeof file === "string" && SOURCE_EXT.test(file);

export function languageOf(file: string) {
  if (/\.go$/.test(file)) return "go";
  if (/\.rs$/.test(file)) return "rust";
  if (SOURCE_EXT.test(file)) return "typescript";
  return "other";
}

/**
 * Edge class used for comparison. Each tool's own kind is kept in `kind`;
 * the class only groups kinds that mean the same thing across tools.
 * `structure` (contains, method-of, receiver) and `import` are counted but
 * not compared symbol-to-symbol (the tools model imports at different
 * granularity: file to file, file to package, file to import statement).
 */
const CLASS: Record<string, string> = {
  calls: "call",
  macros: "call",
  function_ref: "reference",
  types: "reference",
  values: "reference",
  patterns: "reference",
  modules: "import",
  re_exports: "import",
  dynamic_import: "import",
  case_of: "structure",
  declares: "structure",
  call: "call",
  instantiates: "call",
  new: "call",
  indirect_call: "call",
  dispatches_to: "heritage",
  references: "reference",
  reference: "reference",
  "type-reference": "reference",
  uses: "reference",
  implements: "heritage",
  extends: "heritage",
  embeds: "heritage",
  inherits: "heritage",
  imports: "import",
  imports_from: "import",
  import: "import",
  exports: "import",
  "re-exports": "import",
  depends_on: "import",
  contains: "structure",
  method: "structure",
  receiver: "structure",
  member: "structure",
  defines: "structure",
};

export const edgeClass = (kind: string) =>
  Object.hasOwn(CLASS, kind) ? CLASS[kind]! : "other";

/** Classes compared between tools. */
export const COMPARED_CLASSES = new Set(["call", "reference", "heritage"]);

/**
 * Normalise a symbol name so harmless spelling differences between tools
 * do not count as different symbols: graphify writes `.Get()` and `NewMux()`,
 * other tools write `Get` and `NewMux`; generic parameters are dropped;
 * a qualified name keeps only its last segment (the container is separate).
 */
export function normName(raw: string | null | undefined) {
  if (raw == null) return "";
  let s = String(raw).trim();
  s = s.replace(/^[.:#]+/, "");
  s = s.replace(/\(\)$/, "");
  s = s.replace(/\(.*$/, "");
  s = s.replace(/<.*$/, "");
  s = s.replace(/\[.*$/, "");
  const parts = s.split(/::|\.|#/).filter(Boolean);
  s = parts.length ? parts[parts.length - 1]! : s;
  return s.replace(/^["'`]|["'`]$/g, "");
}

/** Normalise a container name: `(*Mux)` and `*Mux[T]` become `Mux`. */
export function normContainer(raw: string | null | undefined) {
  if (raw == null || raw === "") return undefined;
  let s = String(raw).trim();
  s = s.replace(/^\(+|\)+$/g, "").replace(/^[*&]+/, "");
  s = s.replace(/^(?:mut\s+|dyn\s+)/, "");
  s = s.replace(/<.*$/, "").replace(/\[.*$/, "");
  const parts = s.split(/::|\./).filter(Boolean);
  s = parts.length ? parts[parts.length - 1]! : s;
  return s || undefined;
}

/** Coarse target kind, so buckets can say what kind of symbol a link points at. */
const KIND: Record<string, string> = {
  function: "callable",
  method: "callable",
  constructor: "callable",
  getter: "callable",
  setter: "callable",
  macro: "callable",
  callable: "callable",
  route: "callable",
  struct: "type",
  interface: "type",
  type: "type",
  type_alias: "type",
  class: "type",
  enum: "type",
  trait: "type",
  impl: "type",
  union: "type",
  namespace: "module",
  module: "module",
  package: "module",
  file: "module",
  field: "member",
  property: "member",
  variant: "member",
  enum_member: "member",
  var: "value",
  variable: "value",
  const: "value",
  constant: "value",
  static: "value",
};

export const coarseKind = (kind: string) =>
  Object.hasOwn(KIND, kind) ? KIND[kind]! : "other";

/** Map half-open UTF-16 offsets (JavaScript string indexes) to 1-based lines. */
export function lineIndex(text: string) {
  const starts = [0];
  for (let i = 0; i < text.length; i++)
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** `L12` or `L12-L20` or `12` to 12. */
export function parseLoc(loc: string | number | null | undefined) {
  if (loc == null) return undefined;
  const m = /(\d+)/.exec(String(loc));
  return m ? Number(m[1]) : undefined;
}

export function countBy<T>(items: T[], key: (item: T) => string) {
  const out: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  for (const item of items) {
    const k = key(item);
    out[k] = (out[k] ?? 0) + 1;
  }
  return sortKeys(out);
}

export function sortKeys<V>(obj: Record<string, V>) {
  return Object.fromEntries(
    Object.entries({ ...obj }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export const cmp = <T extends string | number>(a: T, b: T) =>
  a < b ? -1 : a > b ? 1 : 0;

/** Stable order for normalised output so reruns write identical files. */
export function sortSymbols(symbols: NormSymbol[]) {
  return symbols.sort(
    (a, b) =>
      cmp(a.file, b.file) ||
      a.line - b.line ||
      cmp(a.name, b.name) ||
      cmp(a.kind, b.kind) ||
      cmp(a.container ?? "", b.container ?? ""),
  );
}

export function edgeSortKey(e: NormEdge) {
  return [
    e.from.file,
    String(e.from.line ?? 0).padStart(7, "0"),
    e.from.symbol,
    e.kind,
    e.to.file ?? "",
    String(e.to.line ?? 0).padStart(7, "0"),
    e.to.symbol,
    e.certainty ?? "",
  ].join("\u0000");
}

export function sortEdges<E extends NormEdge>(edges: E[]) {
  const keyed = edges.map((e): [string, E] => [edgeSortKey(e), e]);
  keyed.sort((a, b) => cmp(a[0], b[0]));
  return keyed.map(([, e]) => e);
}

/** Summary counts for one tool's normalised output. */
export function summarise(result: Normalised) {
  return {
    files: result.files?.length ?? 0,
    symbols: result.symbols.length,
    symbolsByKind: countBy(result.symbols, (s) => s.kind),
    edges: result.edges.length,
    edgesByKind: countBy(result.edges, (e) => e.kind),
    edgesByCertainty: countBy(
      result.edges,
      (e) => `${e.class}:${e.certainty ?? "-"}`,
    ),
  };
}

/**
 * Normalised results are written as JSON Lines (one header, then one line per
 * symbol and per edge), because a large repository's output does not fit in
 * one JavaScript string.
 */
export function writeNormalised(file: string, result: Normalised) {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    const { symbols, edges, ...meta } = result;
    let buf = `${JSON.stringify({ meta })}\n`;
    const flush = (force: boolean) => {
      if (buf.length > (force ? 0 : 1 << 20)) {
        writeSync(fd, buf);
        buf = "";
      }
    };
    for (const s of symbols) {
      buf += `${JSON.stringify({ s })}\n`;
      flush(false);
    }
    for (const e of edges) {
      buf += `${JSON.stringify({ e })}\n`;
      flush(false);
    }
    flush(true);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export function readNormalised(file: string) {
  const fd = openSync(file, "r");
  const out: Normalised = { symbols: [], edges: [] };
  try {
    const chunk = Buffer.alloc(1 << 22);
    let rest = "";
    const take = (line: string) => {
      if (!line) return;
      const row = JSON.parse(line) as {
        s?: NormSymbol;
        e?: NormEdge;
        meta?: Partial<Normalised>;
      };
      if (row.s) out.symbols.push(row.s);
      else if (row.e) out.edges.push(row.e);
      else if (row.meta) Object.assign(out, row.meta);
    };
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      const text = rest + chunk.toString("utf8", 0, n);
      const lines = text.split("\n");
      rest = lines.pop()!;
      for (const line of lines) take(line);
    }
    take(rest);
  } finally {
    closeSync(fd);
  }
  return out;
}
