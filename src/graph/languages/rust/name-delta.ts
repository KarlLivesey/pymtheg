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
 * The files whose decisions a name delta can change: the edited files, and
 * every file whose facts spell a name in the delta. A by-name item whose own
 * facts spell a delta name (a constant in a written type, a macro whose body
 * calls a changed function) joins the delta, and so does the alias an import
 * of a delta name binds. Undefined when such an item is
 * of another kind, or the files exceed the limit: then the full pass runs.
 */
export function nameDeltaScope(
  files: readonly { path: string; result: ParseResult }[],
  edited: readonly string[],
  delta: ReadonlySet<string>,
): string[] | undefined {
  const names = new Set(delta);
  const facts = files.map((file) => ({
    path: file.path,
    result: file.result,
    text: JSON.stringify([
      file.result.symbols,
      file.result.links,
      file.result.data,
    ]),
  }));
  for (let grew = true; grew; ) {
    grew = false;
    const spells = spelling(names);
    for (const file of facts) {
      if (!spells.test(file.text)) continue;
      for (const symbol of file.result.symbols) {
        if (names.has(symbol.name)) continue;
        if (!spells.test(JSON.stringify(symbol.data ?? null))) continue;
        if (!BY_NAME.has(symbol.kind)) return undefined;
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
  for (const file of facts) if (spells.test(file.text)) scope.add(file.path);
  if (scope.size > Math.max(MINIMUM_LIMIT, files.length / SHARE_LIMIT))
    return undefined;
  return [...scope].sort();
}
