// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import { count } from "../../work.js";
import { importPathOf, moduleOf } from "./gomod.js";
import { TYPE_KINDS } from "./model.js";
import { type Decision, UNRESOLVED } from "./decision.js";
import { exported, type Pkg } from "./resolver-types.js";
import { interfaceMember, interfaceMethods } from "./resolve-identity.js";
import { lossy, pkgOf } from "./resolve-scope.js";
import {
  embedded,
  MAX_EMBED_DEPTH,
  MAX_EMBED_PATHS,
  selectName,
  viewOf,
} from "./resolve-select.js";
import { cut, memoGet, memoSet } from "./resolve-memo.js";
import type { GoResolver } from "./resolve.js";

export function mayReach(
  r: GoResolver,
  from: string | undefined,
  to: string,
): boolean {
  if (from === undefined) return true;
  return from === to || reachSet(r, from).has(to);
}

/**
 * Packages whose types a type of package `from` may contain: its project
 * imports, transitively. A package whose imports are not all known (a lossy
 * package: one with a failed or untrusted file) may import any
 * package Go lets it import (not `main`, not a `_test` package, `internal/`
 * only from within its parent), and onward from those.
 */
export function reachSet(r: GoResolver, from: string): Set<string> {
  const cached = r.reachSets.get(from);
  if (cached) return cached;
  const seen = new Set([from]);
  const queue = [from];
  const visit = (key: string) => {
    if (!seen.has(key)) {
      seen.add(key);
      queue.push(key);
    }
  };
  while (queue.length) {
    const key = queue.shift()!;
    const pkg = r.pkgs.get(key) ?? r.failedOnly.get(key);
    if (!pkg) continue;
    // A failed file's imports are unknown.
    if (r.lossyPackages.has(pkg.key))
      for (const target of r.pkgs.values()) {
        if (canImport(r, pkg, target)) visit(target.key);
      }
    for (const path of pkg.files) {
      const info = r.files.get(path)!;
      for (const entry of [...info.imports.values(), ...info.dots])
        for (const target of entry.reach) visit(target.key);
    }
  }
  r.reachSets.set(from, seen);
  return seen;
}

/** Go's import rules: could package `from` import package `target`? */
export function canImport(r: GoResolver, from: Pkg, target: Pkg): boolean {
  if (target.importPath === undefined || target.name === "main") return false;
  const parts = target.importPath.split("/");
  const internal = parts.lastIndexOf("internal");
  if (internal < 0) return true;
  const parent = parts.slice(0, internal).join("/");
  const importer = importPathOf(r.layout, from.directory);
  return (
    parent === "" ||
    (importer !== undefined &&
      (importer === parent || importer.startsWith(`${parent}/`)))
  );
}

/**
 * Can code outside the project obtain package `pkgKey`'s unexported method `name`
 * (and so implement interfaces that need it)? Only through an exported CARRIER
 * declared in an OUTSIDE-REACHABLE package: an exported, package-level, non-test
 * type whose method set includes it. Method sets come from `view` and the
 * selector rule, so carriers through embedding (any depth, pointers, embedded
 * interfaces), defined types, aliases, alias literals and generic declarations are
 * all covered transitively. A type whose structure cannot be determined might
 * carry it: yes.
 */
export function hiddenReachable(
  r: GoResolver,
  name: string,
  pkgKey: string,
): boolean {
  const key = `${pkgKey}\u0000${name}`;
  const cached = memoGet(r.hiddenMemo, key);
  if (cached !== undefined) return cached;
  const cutoffs = r.cutoffs;
  const reachable = hiddenCarrier(r, name, pkgKey) !== undefined;
  if (r.cutoffs === cutoffs) memoSet(r.hiddenMemo, key, reachable);
  return reachable;
}

/**
 * The first carrier (see `hiddenReachable`) of package `pkgKey`'s
 * unexported method `name`, in symbol order, among `types` (default: every
 * type that may carry a name of that package), or undefined.
 */
export function hiddenCarrier(
  r: GoResolver,
  name: string,
  pkgKey: string,
  types?: Iterable<GraphSymbol>,
): GraphSymbol | undefined {
  for (const type of types ?? possibleCarriers(r, pkgKey)) {
    if (types && !mayCarry(r, type)) continue;
    count("go.carriersAsked");
    if (carries(r, type, name, pkgKey)) return type;
  }
  return undefined;
}

/** An exported, package-level, non-test type of an outside-reachable package. */
function mayCarry(r: GoResolver, type: GraphSymbol): boolean {
  return (
    TYPE_KINDS.has(type.kind) &&
    exported(type.name) &&
    !(type.data as { local?: boolean } | undefined)?.local &&
    !r.files.get(type.file)?.fact.test &&
    outsideReachable(r, pkgOf(r, type))
  );
}

/**
 * The types to ask for package `pkgKey`'s unexported names, in symbol order.
 * Generated code can have thousands of such names and of types, and nearly
 * every type has only the members declared on it: those are asked only for
 * names of their own package.
 */
function possibleCarriers(r: GoResolver, pkgKey: string): GraphSymbol[] {
  const known = r.carriers.byPackage.get(pkgKey);
  if (known) return known;
  r.carriers.all ??= [...r.symbolsById.values()]
    .filter((type) => mayCarry(r, type))
    .map((type) => ({ type, only: onlyPackage(r, type) }));
  const types = r.carriers.all
    .filter(({ only }) => only === undefined || only === pkgKey)
    .map(({ type }) => type);
  r.carriers.byPackage.set(pkgKey, types);
  return types;
}

/** The type's package, when no member of the type can be of another one. */
function onlyPackage(r: GoResolver, type: GraphSymbol): string | undefined {
  // Another kind of type may take its underlying type's fields.
  if (type.kind !== "struct" && type.kind !== "interface") return undefined;
  const cutoffs = r.cutoffs;
  let own: boolean;
  try {
    own = !viewOf(r, type).unknown && !embedded(r, type).length;
  } catch {
    return undefined; // Left to `carries`, which reports it where it is asked.
  }
  return own && r.cutoffs === cutoffs ? pkgOf(r, type)?.key : undefined;
}

/** The type's method set includes (or may include) package `pkgKey`'s unexported `name`. */
export function carries(
  r: GoResolver,
  type: GraphSymbol,
  name: string,
  pkgKey: string,
): boolean {
  const view = viewOf(r, type);
  // An unknown structure might carry it, if its package can reach `pkgKey`.
  if (
    view.unknown &&
    !view.externalOnly &&
    mayReach(r, pkgOf(r, type)?.key, pkgKey)
  )
    return true;
  if (view.iface) {
    const flat = interfaceMember(
      r,
      view.iface,
      name,
      undefined,
      pkgKey,
      [],
      true,
    );
    return flat.syms.length > 0 || flat.unknown;
  }
  return selectName(r, [type], name, undefined, pkgKey).kind !== "none";
}

/**
 * A package that code outside the project can import: not `package main`, not a
 * `_test` package, and no `internal` element in its import path relative to its
 * own module (a nested go.mod starts a new module with a plain path). Assumes
 * modules sharing the path prefix above an `internal/` directory are in the
 * captured project (see the change note).
 */
export function outsideReachable(r: GoResolver, pkg: Pkg | undefined): boolean {
  if (!pkg) return true;
  if (pkg.name === "main" || pkg.name.endsWith("_test")) return false;
  const module = moduleOf(r.layout, pkg.directory);
  if (!module) return true;
  const relative =
    module.directory === ""
      ? pkg.directory
      : pkg.directory.slice(module.directory.length + 1);
  return !relative.split("/").includes("internal");
}

/** The type embeds, at any depth, a type outside the project (or an unresolvable one). */
export function embedsExternal(
  r: GoResolver,
  type: GraphSymbol,
  seen = new Set<string>(),
): boolean {
  const cached = memoGet(r.externalMemo, type.id);
  if (cached !== undefined) return cached;
  // Already on this route (a cycle): the answer for the route is the rest's.
  if (seen.has(type.id)) return cut(r, false);
  const cutoffs = r.cutoffs;
  seen.add(type.id);
  const view = viewOf(r, type);
  let result = !!view.unknown;
  for (const item of view.iface ? embedded(r, type) : view.embedded) {
    if (item.value.kind !== "project") result = true;
    else if (item.value.syms.some((sym) => embedsExternal(r, sym, seen)))
      result = true;
    if (result) break;
  }
  if (r.cutoffs === cutoffs) memoSet(r.externalMemo, type.id, result);
  return result;
}

/**
 * Every method name a type can have, its own and those it can promote, or
 * undefined where it may have others: anything not known, an alias, an
 * embedded type with several declarations, or embedding past the selector's
 * limits (`selectIn`), whose answer is then not "no such method".
 */
export function methodNames(
  r: GoResolver,
  type: GraphSymbol,
  known: Map<string, MethodNames | undefined>,
): MethodNames | undefined {
  // Met again on its own route (an embedding cycle): not known.
  if (known.has(type.id)) return known.get(type.id);
  known.set(type.id, undefined);
  const view = viewOf(r, type);
  if (view.unknown || type.kind === "alias") return undefined;
  const pkg = pkgOf(r, type);
  const own = pkg && r.memberMethodNames.get(`${pkg.key}\u0000${type.name}`);
  const names = new Set(own);
  let depth = 0;
  let paths = 1;
  for (const iface of view.iface ?? []) {
    const methods = interfaceMethods(r, iface);
    if (!methods) return undefined;
    for (const { name } of methods.values()) names.add(name);
  }
  for (const { value } of view.embedded) {
    if (value.kind !== "project" || value.syms.length !== 1) return undefined;
    const inner = methodNames(r, value.syms[0]!, known);
    if (!inner) return undefined;
    for (const name of inner.names) names.add(name);
    depth = Math.max(depth, inner.depth + 1);
    paths += inner.paths;
  }
  if (depth > MAX_EMBED_DEPTH || paths > MAX_EMBED_PATHS) return undefined;
  const result = { names, depth, paths };
  known.set(type.id, result);
  return result;
}
export interface MethodNames {
  names: ReadonlySet<string>;
  /** Embedding levels below the type, and the embedded elements on them. */
  depth: number;
  paths: number;
}

/**
 * Unknown receiver: every concrete project method of that name that a value
 * could carry, in any package and including test files; an unexported name only
 * from the caller's own package (elsewhere it is a different identifier). Always
 * open: the value may be of a type outside the project, or (with a failed or
 * untrusted file that could declare one) an unseen declaration.
 */
export function byName(r: GoResolver, name: string, from: string): Decision {
  const info = r.files.get(from);
  if (!info?.pkg) return UNRESOLVED;
  const found = (r.methodsByName.get(name) ?? []).filter(
    (symbol) => exported(name) || pkgOf(r, symbol)?.key === info.pkg!.key,
  );
  // A failed or untrusted file may declare a method of this name that the
  // set cannot list: an exported name in any such package, an unexported one
  // only in the caller's own.
  const unseen = exported(name) ? r.lossyPackages.size > 0 : lossy(r, info.pkg);
  // Never definite: a single possibility stays unresolved (interface gap 3).
  return found.length >= 2
    ? {
        ids: found.map((symbol) => symbol.id),
        definite: false,
        open: unseen
          ? ["receiver-type-unknown", "declarations-may-be-unseen"]
          : ["receiver-type-unknown"],
      }
    : UNRESOLVED;
}
