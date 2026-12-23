// SPDX-License-Identifier: MIT
/**
 * The SCIP side of the C-43 join: each document's occurrences as byte
 * ranges, the parsed graph symbols by file, and the design B traces of
 * answered sites.
 */
import { parseSymbol, type ScipDocument } from "./scip.js";
import type { JoinFile, LinkTrace, TraceEntry } from "./toolchain-join.js";
import { category } from "./toolchain-join-symbols.js";
import {
  type FileText,
  type Occurrence,
  textByte,
  textOffset,
  textSlice,
} from "./toolchain-join-text.js";

/** The documents' occurrences, by file, with their definitions. */
export interface ScipOccurrences {
  defs: Map<string, { path: string; s: number; e: number }>;
  defCount: Map<string, number>;
  occurrences: Map<string, Occurrence[]>;
  checkoutCrates: Set<string>;
  fileCrate: Map<string, string>;
  /** The documents read (the first of each path). */
  seen: Set<string>;
  duplicateDocuments: Set<string>;
}

/** SCIP occurrences, by file, as byte ranges. */
export function indexOccurrences(
  documents: readonly ScipDocument[],
  texts: ReadonlyMap<string, FileText>,
): ScipOccurrences {
  const defs = new Map<string, { path: string; s: number; e: number }>();
  const defCount = new Map<string, number>();
  const occurrences = new Map<string, Occurrence[]>();
  const checkoutCrates = new Set<string>();
  const fileCrate = new Map<string, string>();
  const seen = new Set<string>();
  const duplicateDocuments = new Set<string>();
  for (const doc of documents) {
    const t = texts.get(doc.path);
    if (!t) continue;
    if (seen.has(doc.path)) {
      duplicateDocuments.add(doc.path);
      continue;
    }
    seen.add(doc.path);
    const list: Occurrence[] = [];
    for (const o of doc.occurrences) {
      const local = o.symbol.startsWith("local ");
      const key = local ? `${doc.path}\u0000${o.symbol}` : o.symbol;
      const def = (o.roles & 1) !== 0;
      // An invalid second local definition still makes the ID ambiguous.
      if (def && local) defCount.set(key, (defCount.get(key) ?? 0) + 1);
      const s = textOffset(t, o.range[0], o.range[1], local);
      const e = textOffset(t, o.range[2], o.range[3], local);
      if (s < 0 || e < s) continue;
      if (def) {
        if (!local) defCount.set(key, (defCount.get(key) ?? 0) + 1);
        if (!defs.has(key)) defs.set(key, { path: doc.path, s, e });
        if (!local) {
          const q = parseSymbol(o.symbol);
          checkoutCrates.add(`${q.crate} ${q.version}`);
          if (!fileCrate.has(doc.path)) fileCrate.set(doc.path, q.crate);
        }
      }
      list.push({
        s,
        e,
        key,
        symbol: o.symbol,
        def,
        ...(o.inactive ? { inactive: true as const } : {}),
      });
    }
    list.sort((x, y) => x.s - y.s || x.e - y.e);
    occurrences.set(doc.path, list);
  }
  return {
    defs,
    defCount,
    occurrences,
    checkoutCrates,
    fileCrate,
    seen,
    duplicateDocuments,
  };
}

/** A parsed graph symbol with its range in bytes. */
export interface ByteSymbol {
  id: string;
  name: string;
  kind: string;
  start: number;
  end: number;
}

/** Pymtheg symbols, by file, as byte ranges. */
export function symbolsByFile(
  files: readonly JoinFile[],
  texts: ReadonlyMap<string, FileText>,
): Map<string, ByteSymbol[]> {
  const out = new Map<string, ByteSymbol[]>();
  for (const f of files) {
    const t = texts.get(f.path)!;
    out.set(
      f.path,
      f.result.symbols.map((symbol, i) => ({
        id: f.symbolIds[i]!,
        name: symbol.name,
        kind: symbol.kind,
        start: textByte(t, symbol.range.start),
        end: textByte(t, symbol.range.end),
      })),
    );
  }
  return out;
}

/** The innermost symbol of a name (and kind) whose range holds a byte. */
export function symbolAt(
  symbols: ReadonlyMap<string, readonly ByteSymbol[]>,
  path: string,
  at: number,
  name: string,
  kinds: ReadonlySet<string> | undefined,
): ByteSymbol | undefined {
  let best: ByteSymbol | null = null;
  for (const sym of symbols.get(path) ?? [])
    if (
      sym.start <= at &&
      at < sym.end &&
      sym.name === name &&
      (!kinds || kinds.has(sym.kind)) &&
      (!best || sym.end - sym.start < best.end - best.start)
    )
      best = sym;
  return best ?? undefined;
}

/** Design B: the traces of answered sites and of their enclosing functions. */
export interface TraceRecorder {
  readonly traces: Map<string, Map<number, LinkTrace>>;
  readonly functionTraces: Map<string, { entries: TraceEntry[]; at: number[] }>;
  readonly scip: ScipOccurrences;
  readonly texts: ReadonlyMap<string, FileText>;
  readonly symbols: ReadonlyMap<string, readonly ByteSymbol[]>;
  /** Whether a `name version` key in a file can name several packages. */
  readonly ambiguous: (path: string, key: string) => boolean;
}

export function createTraceRecorder(
  scip: ScipOccurrences,
  texts: ReadonlyMap<string, FileText>,
  symbols: ReadonlyMap<string, readonly ByteSymbol[]>,
  ambiguous: TraceRecorder["ambiguous"],
): TraceRecorder {
  return {
    traces: new Map(),
    functionTraces: new Map(),
    scip,
    texts,
    symbols,
    ambiguous,
  };
}

/** What one occurrence binds. */
function entryOf(
  rec: TraceRecorder,
  o: Occurrence,
  path: string,
): TraceEntry | null {
  const { defs, checkoutCrates } = rec.scip;
  if (o.symbol.startsWith("local "))
    return { k: "local", defined: defs.has(o.key) };
  const p = parseSymbol(o.symbol);
  // A crate root (`crate::`, `self::` at the root) always exists, but a
  // `use` can give the crate another name.
  if (category(p) === "crate-root") {
    const written = textSlice(rec.texts.get(path)!, o.s, o.e);
    return ["crate", "self", "super", "$crate"].includes(written) ||
      written === p.crate.replaceAll("-", "_")
      ? null
      : { k: "root", written };
  }
  // Which package an ambiguous key names cannot be told: unseen.
  if (rec.ambiguous(path, `${p.crate} ${p.version}`)) return { k: "generated" };
  if (!checkoutCrates.has(`${p.crate} ${p.version}`))
    return { k: "library", crate: p.crate };
  const def = defs.get(o.key);
  if (!def) return { k: "generated" };
  const name = textSlice(rec.texts.get(def.path)!, def.s, def.e).replace(
    /^r#/,
    "",
  );
  const found = symbolAt(rec.symbols, def.path, def.s, name, undefined);
  // With the name written at the site (Sol review item 7: a renamed
  // re-export binds the written name, not the declaration's).
  if (found)
    return {
      k: "item",
      id: found.id,
      written: textSlice(rec.texts.get(path)!, o.s, o.e).replace(/^r#/, ""),
    };
  // A named field (a term of a type) is no graph symbol: its entry is the
  // type that declares it and the field's name, so the label reads the
  // type's own selection and whether the field itself is under a cfg
  // (manager's review of 90c66e77, items 2 and 6).
  const n = p.kinds.length;
  if (n >= 2 && p.kinds[n - 1] === "term" && p.kinds[n - 2] === "type") {
    let owner: { id: string; start: number; end: number } | undefined;
    for (const sym of rec.symbols.get(def.path) ?? [])
      if (
        sym.start <= def.s &&
        def.s < sym.end &&
        sym.name === p.path[n - 2] &&
        (!owner || sym.end - sym.start < owner.end - owner.start)
      )
        owner = sym;
    if (owner) return { k: "field", owner: owner.id, name };
  }
  return { k: "generated" };
}

function traceOf(
  rec: TraceRecorder,
  path: string,
  from: number,
  to: number,
): TraceEntry[] {
  const list = rec.scip.occurrences.get(path) ?? [];
  const seenKeys = new Set<string>();
  const out: TraceEntry[] = [];
  for (const o of list) {
    if (o.s < from) continue;
    if (o.s >= to) break;
    // A definition is no binding the site passes through (a module's
    // definition sits at the start of its file, inside the first item).
    if (o.def) continue;
    if (o.e > to || seenKeys.has(o.key)) continue;
    seenKeys.add(o.key);
    const entry = entryOf(rec, o, path);
    if (entry) out.push(entry);
  }
  return out;
}

function functionTrace(
  rec: TraceRecorder,
  path: string,
  fn: { id: string; start: number; end: number },
) {
  let found = rec.functionTraces.get(fn.id);
  if (found) return found;
  const list = rec.scip.occurrences.get(path) ?? [];
  const seenKeys = new Set<string>();
  found = { entries: [], at: [] };
  for (const o of list) {
    if (o.s < fn.start) continue;
    if (o.s >= fn.end) break;
    if (o.def || o.inactive) continue;
    if (seenKeys.has(o.key)) continue;
    seenKeys.add(o.key);
    const entry = entryOf(rec, o, path);
    if (!entry) continue;
    found.entries.push(entry);
    found.at.push(o.s);
  }
  rec.functionTraces.set(fn.id, found);
  return found;
}

/** Design B: the trace of one answered site (checkout or library). */
export function recordTrace(
  rec: TraceRecorder,
  f: JoinFile,
  link: JoinFile["result"]["links"][number],
  index: number,
  siteStart: number,
  e: number,
): void {
  const t = rec.texts.get(f.path)!;
  const start = textByte(t, link.range.start);
  const receiver = /\./.test(
    f.text.slice(link.range.start, siteStart).replace(/\.\.|"[^"]*"/g, ""),
  );
  let enclosing: { id: string; start: number; end: number } | undefined;
  if (receiver)
    for (const sym of rec.symbols.get(f.path) ?? [])
      if (
        (sym.kind === "function" || sym.kind === "method") &&
        sym.start <= start &&
        e <= sym.end &&
        (!enclosing || sym.start > enclosing.start)
      )
        enclosing = sym;
  let traceGroup = rec.traces.get(f.path);
  if (!traceGroup)
    rec.traces.set(f.path, (traceGroup = new Map<number, LinkTrace>()));
  if (enclosing) {
    const fn = functionTrace(rec, f.path, enclosing);
    let upTo = 0;
    while (upTo < fn.at.length && fn.at[upTo]! < e) upTo++;
    traceGroup.set(index, { receiver, enclosing: enclosing.id, upTo });
  } else
    traceGroup.set(index, {
      receiver,
      entries: traceOf(rec, f.path, start, e),
    });
}
