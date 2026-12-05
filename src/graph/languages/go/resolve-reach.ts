// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import { importPathOf, moduleOf } from "./gomod.js";
import { TYPE_KINDS } from "./model.js";
import { type Decision, UNRESOLVED } from "./decision.js";
import { exported, MAX_DEPTH, type Pkg, unique } from "./resolver-types.js";
import { countsMatch, ownTypeParameters } from "./type-identity.js";
import { interfaceMember } from "./resolve-identity.js";
import { ownersOf } from "./resolve-links.js";
import { lossy, pkgOf } from "./resolve-scope.js";
import { embedded, selectName, viewOf } from "./resolve-select.js";
import { cut, memoGet, memoSet } from "./resolve-memo.js";
import type { GoResolver } from "./resolve.js";

/** Some declaration-lossy package can reach package `to` (or is it). */
export function lossyReaches(r: GoResolver, to: string | undefined): boolean {
  if (to === undefined) return r.lossyPackages.size > 0;
  for (const from of r.lossyPackages) if (mayReach(r, from, to)) return true;
  return false;
}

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
  let reachable = false;
  for (const type of r.symbolsById.values()) {
    if (!TYPE_KINDS.has(type.kind) || !exported(type.name)) continue;
    if ((type.data as { local?: boolean } | undefined)?.local) continue;
    if (r.files.get(type.file)?.fact.test) continue;
    if (!outsideReachable(r, pkgOf(r, type))) continue;
    if (carries(r, type, name, pkgKey)) {
      reachable = true;
      break;
    }
  }
  if (r.cutoffs === cutoffs) memoSet(r.hiddenMemo, key, reachable);
  return reachable;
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
 * Methods that may run for a call of `specs`, from the possible implementers of
 * `sources`. Implementations of an interface are known only when its whole method
 * set is (see `complete`). `open` is set when any member is not proven: its type
 * is not a proven implementer, its selection is uncertain because of an external
 * embedded type (the project declaration it would select otherwise is kept), or
 * it is reached through an embedded interface value (whose dynamic type may be
 * anything implementing that interface, inside or outside the project).
 */
export function implementations(
  r: GoResolver,

  specs: GraphSymbol[],
  name: string,
  sources: GraphSymbol[],
  enumerated: Set<string>,
): { targets: GraphSymbol[]; open: boolean } | undefined {
  // Covered only if an enclosing expansion already enumerates these interfaces'
  // implementers (a wrapper of the same interface adds nothing new).
  if (sources.length && sources.every((iface) => enumerated.has(iface.id)))
    return { targets: [], open: false };
  if (enumerated.size > MAX_DEPTH) return undefined;
  const inner = new Set([...enumerated, ...sources.map((iface) => iface.id)]);
  const out: GraphSymbol[] = [...specs];
  let known = false;
  let open = false;
  for (const iface of sources) {
    if (!r.complete.has(iface.id)) continue;
    known = true;
    const access = pkgOf(r, iface)?.key;
    const proven = new Set(
      (r.implementers.get(iface.id) ?? []).map((type) => type.id),
    );
    for (const type of r.possible.get(iface.id) ?? []) {
      let found = selectName(r, [type], name, undefined, access);
      let certain = proven.has(type.id);
      if (found.kind === "unknown" || found.kind === "failed") {
        // An external embedded type might supply or shadow it; if not, Go selects
        // the project declaration found without that type. Keep it, unproven.
        certain = false;
        open = true;
        found = selectName(r, [type], name, undefined, access, true);
        // Still unknown without external types: a structure that cannot be
        // determined (an unresolvable type, a failed file) may promote any
        // project method of this name. List those that pass the same crude
        // test (parameter and result counts, where known); the set is open.
        if (found.kind === "unknown" || found.kind === "failed")
          out.push(
            ...(r.methodsByName.get(name) ?? []).filter(
              (method) =>
                !ownTypeParameters(method) &&
                (exported(name) || pkgOf(r, method)?.key === access) &&
                specs.some((spec) => countsMatch(spec, method)),
            ),
          );
      }
      if (found.kind !== "found") continue;
      if (!certain) open = true;
      const nested = found.syms.filter(
        (method) =>
          (method.data as { interface?: boolean } | undefined)?.interface,
      );
      out.push(...found.syms.filter((method) => !nested.includes(method)));
      if (nested.length) {
        const deeper = implementations(
          r,
          nested,
          name,
          ownersOf(r, nested),
          inner,
        );
        if (!deeper) return undefined;
        out.push(...deeper.targets);
        open = true;
      }
    }
  }
  return known ? { targets: unique(out), open } : undefined;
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
