// SPDX-License-Identifier: MIT
/**
 * Inherent instance methods of the language's own receivers (primitives,
 * slices, `Option`, `Result`), from the generated standard library table.
 * A method counts when its impl covers every instance of the receiver type
 * and it is stable; `since` is the minor release that stabilized it.
 */
import type { Edition } from "./cargo.js";
import {
  rustStdTable,
  type StdMethod,
  type StdUnit,
  stdMethods,
} from "./std-table.js";

type Receiver = "owned" | "shared" | "mutable";

/** The table's key for a receiver owner as the resolver names it. */
const ownerKey = (owner: string) =>
  owner === "slice::[T]"
    ? "slice"
    : owner === "option::Option" || owner === "result::Result"
      ? `core::${owner}`
      : owner;

const firstStep = (m: StdMethod) =>
  !!m.universal && typeof m.since === "number" && m.receiver !== "none";

let names: Set<string> | undefined;
/** Names of the methods `coreMethod` can answer, for a quick refusal. */
export function coreMethodName(name: string): boolean {
  if (!names) {
    names = new Set();
    for (const [key, list] of rustStdTable().methods) {
      const owner = key.slice(0, key.indexOf("|"));
      if (
        (primitiveReceiver(owner) ||
          ["slice", "core::option::Option", "core::result::Result"].includes(
            owner,
          )) &&
        list.some(firstStep)
      )
        names.add(list[0]!.name);
    }
  }
  return names.has(name);
}

export function primitiveReceiver(type: string): boolean {
  return /^(?:[ui](?:8|16|32|64|128|size)|f(?:32|64)|str|char)$/.test(type);
}

export function coreMethod(
  owner: string,
  name: string,
  receiver: Receiver,
  arity: number,
): { symbol: string; since: number; unit: StdUnit } | undefined {
  const found = stdMethods(ownerKey(owner), name);
  // An impl that covers every instance excludes any other inherent impl
  // declaring the name (E0592), so the match is unique when it exists.
  const method = found.find(firstStep);
  if (
    !method ||
    found.length !== 1 ||
    method.receiver !== receiver ||
    method.arity !== arity ||
    typeof method.since !== "number"
  )
    return;
  return {
    symbol: `${owner}::${name}`,
    // The 128-bit integer types are stable since Rust 1.26.
    since: /[ui]128$/.test(owner) ? Math.max(method.since, 26) : method.since,
    unit: method.unit,
  };
}

const editionFloor = { "2015": 0, "2018": 31, "2021": 56, "2024": 85 };
export function compilerFloor(edition: Edition, rustVersionMinor = 0): number {
  return Math.max(editionFloor[edition], rustVersionMinor);
}

/** The minor release of the toolchain the table was generated from. */
export function tableMinor(): number {
  return rustStdTable().minor;
}

let splitOwners: Set<string> | undefined;
/** Whether std declares inherent methods on this receiver type as well. */
export function stdSplitOwner(owner: string): boolean {
  if (!splitOwners) {
    splitOwners = new Set();
    for (const list of rustStdTable().methods.values())
      for (const m of list) if (m.unit === "std") splitOwners.add(m.owner);
  }
  return splitOwners.has(ownerKey(owner));
}
