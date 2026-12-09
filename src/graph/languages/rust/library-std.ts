// SPDX-License-Identifier: MIT
/**
 * The Rust standard library's preludes, exports and associated items, read
 * from the generated table of the pinned toolchain's core, alloc and std.
 */
import type { Edition } from "./cargo.js";
import type { ExportNamespace } from "./library.js";
import {
  rustStdTable,
  stableBy,
  stdKeyStable,
  stdMayImplement,
  stdMethods,
  stdPathItems,
  stdTraitItems,
  type StdPath,
} from "./std-table.js";
import { moduleTable } from "./owned-caches.js";

type PreludeNamespace = "type" | "value" | "macro" | "derive";

const typeKinds = new Set(["m", "s", "S", "e", "u", "r", "a", "p"]);
const valueKinds = new Set(["f", "k", "x", "V", "S"]);
const macroKinds: Record<string, PreludeNamespace> = {
  b: "macro",
  d: "derive",
};

const inNamespace = (p: StdPath, ns: PreludeNamespace) =>
  ns === "type"
    ? typeKinds.has(p.kind)
    : ns === "value"
      ? valueKinds.has(p.kind)
      : macroKinds[p.kind] === ns;

type Preludes = {
  /** `unit|edition|namespace|name` -> the item's declaring key. */
  entries: Map<string, string>;
  /** `unit|key|namespace` -> its shortest public path outside the preludes. */
  homes: Map<string, string>;
};
let preludes: Preludes | undefined;
moduleTable(
  "library-std.preludes",
  () => preludes,
  () => (preludes = undefined),
);

/**
 * The standard preludes, `{std,core}::prelude::rust_20xx` and the root bang
 * macros that `#[macro_use] extern crate std` (or core) supplies. Only names
 * stable at their prelude path count.
 */
function standardPreludes(): Preludes {
  if (preludes) return preludes;
  const entries = new Map<string, string>();
  const homes = new Map<string, { path: string; length: number }>();
  for (const [at, items] of rustStdTable().paths) {
    const [unit, path] = at.split("|") as [string, string];
    const parts = path.split("::");
    for (const p of items) {
      for (const ns of ["type", "value", "macro", "derive"] as const) {
        if (!inNamespace(p, ns)) continue;
        const prelude = /^prelude::rust_(\d{4})::([^:]+)$/.exec(path);
        if (prelude && ns !== "macro" && typeof p.since === "number")
          entries.set(`${unit}|${prelude[1]}|${ns}|${prelude[2]}`, p.key);
        else if (
          parts.length === 1 &&
          ns === "macro" &&
          typeof p.since === "number"
        )
          for (const edition of ["2015", "2018", "2021", "2024"])
            entries.set(`${unit}|${edition}|macro|${path}`, p.key);
        if (parts[0] === "prelude") continue;
        const home = `${unit}|${p.key}|${ns}`;
        const known = homes.get(home);
        if (
          !known ||
          parts.length < known.length ||
          (parts.length === known.length && path < known.path)
        )
          homes.set(home, { path, length: parts.length });
      }
    }
  }
  // Bang macros in a prelude module join the root macros of every edition.
  for (const [at, items] of rustStdTable().paths) {
    const m = /^(std|core)\|prelude::rust_(\d{4})::([^:]+)$/.exec(at);
    if (!m) continue;
    for (const p of items)
      if (p.kind === "b" && typeof p.since === "number")
        entries.set(`${m[1]}|${m[2]}|macro|${m[3]}`, p.key);
  }
  preludes = {
    entries,
    homes: new Map([...homes].map(([k, v]) => [k, v.path])),
  };
  return preludes;
}

/**
 * The std path a prelude name stands for, at the edition's prelude. Keep
 * `std` on an implicit std path, even when its implementation is in core or
 * alloc; a macro keeps its root path.
 * https://doc.rust-lang.org/reference/names/preludes.html#standard-library-prelude
 */
export function preludePath(
  name: string,
  edition: Edition | null | undefined,
  namespace: PreludeNamespace,
): string[] | undefined {
  if (!edition) return;
  const { entries, homes } = standardPreludes();
  const key = entries.get(`std|${edition}|${namespace}|${name}`);
  if (!key) return;
  if (namespace === "macro") return [name];
  return homes.get(`std|${key}|${namespace}`)?.split("::");
}

/** Entries that std and core both re-export from the same declaration. */
export function sharedCorePrelude(
  name: string,
  namespace: PreludeNamespace,
): boolean {
  const { entries } = standardPreludes();
  return ["2015", "2018", "2021", "2024"].every((edition) => {
    const std = entries.get(`std|${edition}|${namespace}|${name}`);
    return !std || entries.get(`core|${edition}|${namespace}|${name}`) === std;
  });
}

/**
 * The namespace of a public path of core, alloc or std. Several items at one
 * path (a trait and its derive, a module and its macro) are `multiple`; a
 * tuple or unit struct with a public constructor is both type and value.
 */
export function standardExportNamespace(
  unit: string,
  parts: readonly string[],
): ExportNamespace | undefined {
  const items = stdPathItems(unit, parts.join("::"));
  if (items.length !== 1) return items.length ? "multiple" : undefined;
  const kind = items[0]!.kind;
  if (kind === "S") return "type-value";
  if (kind === "b") return "bang";
  if (kind === "d") return "derive";
  if (kind === "A") return "attribute";
  if (typeKinds.has(kind)) return "type";
  if (valueKinds.has(kind)) return "value";
}

/**
 * How a std value path names its item: an export of a module, an enum
 * variant, or an associated function of a type or trait (`owner`). A type's
 * inherent function counts when exactly one inherent impl declares the name;
 * either one counts only when it is stable at the compiler floor, since a
 * newer inherent function would hide an older extension trait's item.
 */
export function standardValuePathKind(
  unit: string,
  parts: readonly string[],
  floor: number | undefined,
): "export" | "variant" | "owner" | undefined {
  const prefix = parts.slice(0, -1).join("::");
  const name = parts.at(-1)!;
  // A macro at the same path (the `Default` derive) owns no items.
  const owners = stdPathItems(unit, prefix).filter(
    (p) => !["d", "b", "A"].includes(p.kind),
  );
  if (owners.some((p) => p.kind === "m")) return "export";
  if (stdPathItems(unit, parts.join("::")).some((p) => p.kind === "V"))
    return "variant";
  if (floor === undefined || owners.length !== 1) return;
  const owner = owners[0]!;
  if (["s", "S", "e", "u"].includes(owner.kind)) {
    const found = stdMethods(owner.key, name);
    return found.length === 1 && stableBy(found[0]!.since, floor)
      ? "owner"
      : undefined;
  }
  if (owner.kind === "r") {
    const found = stdTraitItems(owner.key, name);
    return found.length === 1 &&
      found[0]!.receiver !== "type" &&
      stableBy(found[0]!.since, floor)
      ? "owner"
      : undefined;
  }
}

let traitsByItem: Map<string, string[]> | undefined;
moduleTable(
  "library-std.traitsByItem",
  () => traitsByItem,
  () => (traitsByItem = undefined),
);
/**
 * For a std type path's function the type declares no inherent item of
 * (`String::from`): the std traits that declare a stable function of the
 * name and that the type may implement. Rust takes the trait item then.
 */
export function standardOwnerTraits(
  unit: string,
  parts: readonly string[],
  floor: number,
): string[] {
  const owners = stdPathItems(unit, parts.slice(0, -1).join("::")).filter(
    (p) => !["d", "b", "A"].includes(p.kind),
  );
  const owner = owners.length === 1 ? owners[0]! : undefined;
  const name = parts.at(-1)!;
  if (!owner || !["s", "S", "e", "u"].includes(owner.kind)) return [];
  if (stdMethods(owner.key, name).length) return [];
  if (!traitsByItem) {
    traitsByItem = new Map();
    for (const list of rustStdTable().traitItems.values())
      for (const item of list) {
        if (item.receiver === "type" || !stdKeyStable(item.trait)) continue;
        const keys = traitsByItem.get(item.name) ?? [];
        if (!keys.includes(item.trait)) keys.push(item.trait);
        traitsByItem.set(item.name, keys);
      }
  }
  return (traitsByItem.get(name) ?? []).filter(
    (trait) =>
      stdMayImplement(owner.key, trait) &&
      stdTraitItems(trait, name).some(
        (i) => i.receiver !== "type" && stableBy(i.since, floor),
      ),
  );
}

/** A declaring key's shortest public type path in a standard crate. */
export function standardHome(unit: string, key: string): string | undefined {
  return standardPreludes().homes.get(`${unit}|${key}|type`);
}

const preludeTraits = new Map<string, Set<string>>();
moduleTable(
  "library-std.preludeTraits",
  () => preludeTraits,
  () => preludeTraits.clear(),
);
/** The traits the std and core preludes of an edition bring into scope. */
export function preludeTraitKeys(edition: Edition): ReadonlySet<string> {
  let keys = preludeTraits.get(edition);
  if (keys) return keys;
  keys = new Set();
  for (const unit of ["std", "core"])
    for (const [at, items] of rustStdTable().paths)
      if (at.startsWith(`${unit}|prelude::rust_${edition}::`))
        for (const p of items)
          if (p.kind === "r" && typeof p.since === "number") keys.add(p.key);
  preludeTraits.set(edition, keys);
  return keys;
}

let rootMacros: Map<string, Set<string>> | undefined;
moduleTable(
  "library-std.rootMacros",
  () => rootMacros,
  () => (rootMacros = undefined),
);
/**
 * The standard crates (`core`, `alloc`, `std`) whose root exports a stable
 * bang macro of this name, from the generated table.
 */
export function standardMacroUnits(name: string): ReadonlySet<string> {
  if (!rootMacros) {
    rootMacros = new Map();
    for (const [at, items] of rustStdTable().paths) {
      const [unit, path] = at.split("|") as [string, string];
      if (
        !path.includes("::") &&
        items.some((p) => p.kind === "b" && typeof p.since === "number")
      ) {
        const units = rootMacros.get(path) ?? new Set<string>();
        units.add(unit);
        rootMacros.set(path, units);
      }
    }
  }
  return rootMacros.get(name) ?? new Set();
}

let traitsByName: Map<string, string[]> | undefined;
moduleTable(
  "library-std.traitsByName",
  () => traitsByName,
  () => (traitsByName = undefined),
);
/** Keys of the standard traits whose public paths end in `name`. */
export function standardTraitsNamed(name: string): readonly string[] {
  if (!traitsByName) {
    const index = new Map<string, Set<string>>();
    for (const [at, items] of rustStdTable().paths) {
      const last = at.slice(Math.max(at.lastIndexOf(":"), at.indexOf("|")) + 1);
      for (const p of items)
        if (p.kind === "r") {
          const keys = index.get(last) ?? new Set<string>();
          keys.add(p.key);
          index.set(last, keys);
        }
    }
    traitsByName = new Map([...index].map(([k, v]) => [k, [...v]]));
  }
  return traitsByName.get(name) ?? [];
}

/** The prelude's derive macros by name, with their std module (`fmt`). */
export const preludeDerives = {
  has: (name: string) => !!preludePath(name, "2015", "derive"),
  get: (name: string) =>
    preludePath(name, "2015", "derive")?.slice(0, -1).join("::"),
};
