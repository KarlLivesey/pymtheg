// SPDX-License-Identifier: MIT
// Name-delta re-resolution: when an edit adds, removes or changes only
// named value items (functions, methods, constants, statics, macros), the
// files whose decisions can change are the edited ones and those whose facts
// spell one of those names.
import type { Json, ParseResult } from "../../types.js";
import { fingerprintText } from "./incremental.js";

/**
 * Item kinds that another file reaches only by spelling their name: in a
 * path, a method call, an import, a macro invocation or a written type.
 * Types, traits, impls and modules are not listed: an impl changes method
 * sets that a call reaches without naming it, a module changes the layout,
 * and a type can be reached through another declaration's written type.
 */
const BY_NAME = new Set(["function", "method", "const", "static", "macro"]);

/** Above this share of the project's files, the full pass is cheaper. */
const SHARE_LIMIT = 8;
const MINIMUM_LIMIT = 64;

type Facts = Pick<ParseResult, "status" | "symbols" | "links"> & ParseResult;
type Entry = Json[];

/** The facts without the symbols named in `names` and their own links. */
function without(result: Facts, names: ReadonlySet<string>): ParseResult {
  const dropped = new Set(
    result.symbols
      .filter((symbol) => names.has(symbol.name))
      .map((symbol) => symbol.key),
  );
  if (!dropped.size) return result;
  const owned = (key: unknown) => typeof key === "string" && dropped.has(key);
  return {
    ...result,
    symbols: result.symbols.filter((symbol) => !dropped.has(symbol.key)),
    links: result.links.filter(
      (link) =>
        !owned(link.sourceKey) &&
        !owned((link.data as { key?: unknown } | undefined)?.key),
    ),
  };
}

/** Rank markers replaced, so entries compare apart from their positions. */
function unranked(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (
      value.length === 2 &&
      (value[0] === "@" || value[0] === "item@") &&
      (typeof value[1] === "number" || value[1] === undefined)
    )
      return value[0];
    return value.map(unranked);
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, unranked(item)]),
    );
  return value;
}

/** Fingerprint symbol entries (name second) grouped by name, as text. */
function byName(entries: readonly Entry[], strip: boolean) {
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    const name = typeof entry[1] === "string" ? entry[1] : "";
    const list = groups.get(name) ?? [];
    list.push(JSON.stringify(strip ? unranked(entry) : entry));
    groups.set(name, list);
  }
  for (const list of groups.values()) list.sort();
  return groups;
}

function differing(
  before: Map<string, string[]>,
  after: Map<string, string[]>,
  into: Set<string>,
): boolean {
  let grew = false;
  for (const name of new Set([...before.keys(), ...after.keys()]))
    if (
      !into.has(name) &&
      JSON.stringify(before.get(name)) !== JSON.stringify(after.get(name))
    ) {
      into.add(name);
      grew = true;
    }
  return grew;
}

/**
 * The names whose items differ between two clean records of one file, when
 * removing those items (and the links they own) leaves the same surface;
 * undefined when the surface differs in anything else, or a differing item
 * is not of a kind reached only by name. Empty when the surfaces are equal.
 */
export function surfaceNameDelta(
  before: ParseResult,
  after: ParseResult,
): Set<string> | undefined {
  if (before.status !== "clean" || after.status !== "clean") return undefined;
  const names = new Set<string>();
  // Pass 0 compares items apart from their positions; later passes compare
  // the remaining items' positions, which removal makes comparable.
  for (let pass = 0; pass < 4; pass++) {
    const old = fingerprintText(without(before, names), "surface");
    const now = fingerprintText(without(after, names), "surface");
    if (old === undefined || now === undefined) return undefined;
    if (old === now) {
      for (const symbol of [...before.symbols, ...after.symbols])
        if (names.has(symbol.name) && !BY_NAME.has(symbol.kind))
          return undefined;
      return names;
    }
    const a = JSON.parse(old) as Json[];
    const b = JSON.parse(now) as Json[];
    if (
      !differing(
        byName(a[5] as Entry[], pass === 0),
        byName(b[5] as Entry[], pass === 0),
        names,
      )
    )
      return undefined;
  }
  return undefined;
}

/** Matches any of the names as a whole Rust identifier. */
function spelling(names: ReadonlySet<string>): RegExp {
  const alternatives = [...names].map((name) =>
    name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}_])`,
    "u",
  );
}

/**
 * Which words a record's facts may hold: one bit per hashed ASCII word of
 * their text. A clear bit proves the word absent; a set one proves nothing,
 * so the text itself is then read. About a thirty-second of the text's size.
 */
type WordFilter = Uint8Array;
/** Each record's word filter, by its result: gone when the record is. */
export type WordFilters = WeakMap<object, WordFilter>;
const HASH_START = 2166136261;
const hashNext = (hash: number, code: number) =>
  Math.imul(hash ^ code, 16777619);
/** A hash's bit in a filter of `bits` bits (a power of two). */
const bitOf = (hash: number, bits: number) =>
  (hash ^ (hash >>> 15)) & (bits - 1);

/** ASCII letters, digits and `_`, by character code. */
const WORD = Uint8Array.from({ length: 128 }, (_, code) =>
  Number(/\w/.test(String.fromCharCode(code))),
);

function wordFilter(text: string): WordFilter {
  let bits = 1024;
  while (bits < text.length / 4) bits *= 2;
  const filter = new Uint8Array(bits / 8);
  let hash = HASH_START;
  let inWord = false;
  for (let i = 0; i <= text.length; i++) {
    // Past the end: NaN, which no word holds. Any other character ends a
    // word too: a name beside a letter outside ASCII is then taken as held,
    // and the text read.
    const code = text.charCodeAt(i);
    if (code < 128 && WORD[code]) {
      hash = hashNext(hash, code);
      inWord = true;
    } else if (inWord) {
      const bit = bitOf(hash, bits);
      filter[bit >> 3]! |= 1 << (bit & 7);
      hash = HASH_START;
      inWord = false;
    }
  }
  return filter;
}

/** Whether text with this filter can spell one of the names as a word. */
function mayHold(filter: WordFilter, names: ReadonlySet<string>): boolean {
  for (const name of names) {
    // Not one ASCII word: the filter says nothing of it.
    if (!/^\w+$/.test(name)) return true;
    let hash = HASH_START;
    for (let i = 0; i < name.length; i++)
      hash = hashNext(hash, name.charCodeAt(i));
    const bit = bitOf(hash, filter.length * 8);
    if (filter[bit >> 3]! & (1 << (bit & 7))) return true;
  }
  return false;
}

/**
 * The files whose decisions a name delta can change: the edited files, and
 * every file whose facts spell a name in the delta. A by-name item whose own
 * facts spell a delta name (a constant in a written type, a macro whose body
 * calls a changed function) joins the delta, and so does the alias an import
 * of a delta name binds. Undefined when such an item is
 * of another kind, or the files exceed the limit: then the full pass runs.
 * With `filters` (kept with the records), only the text of a file that may
 * spell a name, or that has no filter yet, is made and read.
 */
export function nameDeltaScope(
  files: readonly { path: string; result: ParseResult }[],
  edited: readonly string[],
  delta: ReadonlySet<string>,
  filters: WordFilters = new WeakMap(),
): { scope: string[] | undefined; textsRead: number } {
  const names = new Set(delta);
  let textsRead = 0;
  const textOf = ({ result }: { result: ParseResult }) => {
    textsRead++;
    return JSON.stringify([result.symbols, result.links, result.data]);
  };
  /** Whether the file's facts spell a name `spells` matches (`names`). */
  const spelled = (file: { result: ParseResult }, spells: RegExp) => {
    const filter = filters.get(file.result);
    if (filter) return mayHold(filter, names) && spells.test(textOf(file));
    const text = textOf(file);
    filters.set(file.result, wordFilter(text));
    return spells.test(text);
  };
  for (let grew = true; grew; ) {
    grew = false;
    const spells = spelling(names);
    for (const file of files) {
      if (!spelled(file, spells)) continue;
      for (const symbol of file.result.symbols) {
        if (names.has(symbol.name)) continue;
        if (!spells.test(JSON.stringify(symbol.data ?? null))) continue;
        if (!BY_NAME.has(symbol.kind)) return { scope: undefined, textsRead };
        names.add(symbol.name);
        grew = true;
      }
      // An import of a changed name binds it under its alias too (`use
      // a::f as g;`): a file that names only the alias reads the item.
      for (const link of file.result.links) {
        if (link.kind !== "imports" || !spells.test(link.targetName)) continue;
        const alias = (link.data as { alias?: unknown } | undefined)?.alias;
        if (typeof alias !== "string" || !alias || names.has(alias)) continue;
        names.add(alias);
        grew = true;
      }
    }
  }
  const spells = spelling(names);
  const scope = new Set(edited);
  for (const file of files) if (spelled(file, spells)) scope.add(file.path);
  if (scope.size > Math.max(MINIMUM_LIMIT, files.length / SHARE_LIMIT))
    return { scope: undefined, textsRead };
  return { scope: [...scope].sort(), textsRead };
}
