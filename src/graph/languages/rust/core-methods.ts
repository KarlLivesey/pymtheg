// SPDX-License-Identifier: MIT
/**
 * Inherent methods of standard library receivers (primitives, slices and
 * std types), from the generated standard library table. A method counts
 * when its impl covers every instance of the receiver type and it is stable;
 * `since` is the minor release that stabilized it.
 */
import type { Edition } from "./cargo.js";
import { standardHome } from "./library-std.js";
import {
  rustStdTable,
  type StdMethod,
  type StdUnit,
  stdMethods,
} from "./std-table.js";
import { moduleTable } from "./owned-caches.js";

/** Whether a method or trait item of this name is in the table, for a quick refusal. */
export function coreMethodName(name: string): boolean {
  return methodNames().has(name);
}

let names: Set<string> | undefined;
moduleTable(
  "core-methods.names",
  () => names,
  () => (names = undefined),
);
function methodNames(): Set<string> {
  if (!names) {
    names = new Set();
    for (const list of rustStdTable().methods.values())
      names.add(list[0]!.name);
    for (const list of rustStdTable().traitItems.values())
      names.add(list[0]!.name);
  }
  return names;
}

export function primitiveReceiver(type: string): boolean {
  return /^(?:[ui](?:8|16|32|64|128|size)|f(?:32|64)|str|char)$/.test(type);
}

/**
 * The inherent method of a name on a std receiver whose impl covers every
 * instance, perhaps under bounds the receiver may not meet (`bounded`).
 * A covering impl excludes any other inherent impl declaring the name
 * (E0592), so the match is unique when it exists.
 */
export function inherentMethod(
  key: string,
  name: string,
  arity: number,
): { method: StdMethod; params: string[]; bounded: boolean } | undefined {
  const found = stdMethods(key, name);
  const method = found[0];
  const params = method?.universal ?? method?.bounded;
  if (
    found.length !== 1 ||
    !method ||
    !params ||
    typeof method.since !== "number" ||
    !["owned", "shared", "mutable"].includes(method.receiver) ||
    method.arity !== arity
  )
    return;
  return { method, params, bounded: !method.universal };
}

/** The library symbol of a std receiver's method, as `<owner path>::<name>`. */
export function methodSymbol(key: string, method: StdMethod): string {
  const owner =
    key === "slice"
      ? "slice::[T]"
      : !key.includes("::")
        ? key
        : (standardHome(method.unit, key) ??
          standardHome(key.slice(0, key.indexOf("::")), key) ??
          key);
  return `${owner}::${method.name}`;
}

/** The minor release a method is available from on a receiver. */
export function methodSince(key: string, method: StdMethod): number {
  // The 128-bit integer types are stable since Rust 1.26.
  return /^[ui]128$/.test(key)
    ? Math.max(method.since as number, 26)
    : (method.since as number);
}

export type { StdUnit };

const editionFloor = { "2015": 0, "2018": 31, "2021": 56, "2024": 85 };
export function compilerFloor(edition: Edition, rustVersionMinor = 0): number {
  return Math.max(editionFloor[edition], rustVersionMinor);
}

/** The minor release of the toolchain the table was generated from. */
export function tableMinor(): number {
  return rustStdTable().minor;
}

let splitOwners: Set<string> | undefined;
moduleTable(
  "core-methods.splitOwners",
  () => splitOwners,
  () => (splitOwners = undefined),
);
/** Whether std declares inherent methods on this receiver type as well. */
export function stdSplitOwner(key: string): boolean {
  if (!splitOwners) {
    splitOwners = new Set();
    for (const list of rustStdTable().methods.values())
      for (const m of list) if (m.unit === "std") splitOwners.add(m.owner);
  }
  return splitOwners.has(key);
}
