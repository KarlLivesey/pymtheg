// SPDX-License-Identifier: MIT
import type { GraphLink, GraphSymbol } from "../../types.js";
import type { Desc, TypeRef } from "./model.js";
import {
  AMBIGUOUS_IMPORT,
  combine,
  type Decision,
  DISPATCH_LIMIT,
  failed,
  UNRESOLVED,
} from "./decision.js";
import {
  exported,
  externalValue,
  isTypeSymbol,
  staticDesc,
  type TypeValue,
  unique,
} from "./resolver-types.js";
import { denote } from "./resolve-denote.js";
import { interfaceMethods } from "./resolve-identity.js";
import {
  byName,
  hiddenReachable,
  implementations,
  lossyReaches,
} from "./resolve-reach.js";
import {
  importTargets,
  lookupName,
  packageDecl,
  pkgOf,
  scopeLookup,
} from "./resolve-scope.js";
import { selectName, viewOf } from "./resolve-select.js";
import { sameType, typeFromRef, valueType } from "./resolve-typeof.js";
import type { GoResolver } from "./resolve.js";

// ---- link decisions ----------------------------------------------------

export function definite(r: GoResolver, syms: GraphSymbol[]): Decision {
  return { ids: syms.map((symbol) => symbol.id), definite: true };
}

export function resolveLink(r: GoResolver, link: GraphLink): Decision {
  const data = (link.data ?? {}) as {
    expr?: Desc;
    t?: TypeRef;
    child?: string;
    path?: string;
  };
  switch (link.kind) {
    case "contains": {
      const child = r.byFileKey.get(`${link.file}\u0000${data.child}`);
      return child ? definite(r, [child]) : UNRESOLVED;
    }
    case "imports": {
      const info = r.files.get(link.file);
      if (!info || !data.path) return UNRESOLVED;
      const {
        pkgs,
        uncertain,
        failed: cause,
        ambiguous,
      } = importTargets(r, info, data.path);
      if (cause) return failed(cause);
      // Several modules provide the package: Go rejects the import.
      if (ambiguous) return AMBIGUOUS_IMPORT;
      const symbols = pkgs
        .map((pkg) => pkg.symbol)
        .filter((symbol): symbol is GraphSymbol => !!symbol);
      // Which destination Go uses is not proven: never definite.
      return uncertain
        ? {
            ids: symbols.map((symbol) => symbol.id),
            definite: false,
            open: ["import-destination-uncertain"],
          }
        : definite(r, symbols);
    }
    case "receiver": {
      const info = r.files.get(link.file);
      if (!info?.pkg || !data.t) return UNRESOLVED;
      const found = scopeLookup(r, [info.pkg], data.t.n, info, false);
      // The receiver type is not among the package's valid files: failed if
      // the package has failed files (one of them may declare it).
      if (found.cause.length) return failed(found.cause);
      return definite(r, found.syms.filter(isTypeSymbol));
    }
    case "embeds":
    case "references":
    case "calls": {
      // A call through a local binding that holds exactly one func literal
      // (parse fact, `localBinding`): the enclosing function's own.
      if ((link.data as { localBinding?: unknown } | undefined)?.localBinding) {
        const owner = link.sourceId
          ? r.symbolsById.get(link.sourceId)
          : undefined;
        return owner && (owner.kind === "function" || owner.kind === "method")
          ? definite(r, [owner])
          : UNRESOLVED;
      }
      if (data.t) {
        const types = declaredTypes(r, data.t, link.file);
        if (!types.length) {
          const cause = typeCause(r, data.t, link.file);
          if (cause) return failed(cause);
        }
        return definite(r, types);
      }
      if (data.expr) return resolveExpression(r, data.expr, link);
      return UNRESOLVED;
    }
    default:
      return UNRESOLVED;
  }
}

/**
 * Why a written type name found no declaration, when the answer is a failed
 * file: the files that might declare it (none: plainly unresolved).
 */
export function typeCause(
  r: GoResolver,
  ref: TypeRef,
  from: string,
): string[] | undefined {
  if (ref.l !== undefined) return undefined;
  const type = typeFromRef(r, ref, from, 1);
  return type.kind === "failed" ? type.cause : undefined;
}

/** Type references link to the declaration named, including aliases themselves. */
export function declaredTypes(
  r: GoResolver,
  ref: TypeRef,
  from: string,
): GraphSymbol[] {
  if (ref.l !== undefined) {
    const local = r.localTypes.get(`${from}\u0000${ref.l}`);
    return local ? [local] : [];
  }
  if (ref.q === "") return [];
  if (ref.q !== undefined) {
    const base = lookupName(r, ref.q, from);
    return base.e === "pkg" && exported(ref.n)
      ? base.pkgs
          .flatMap((pkg) => packageDecl(r, pkg, ref.n, from))
          .filter(isTypeSymbol)
      : [];
  }
  const found = lookupName(r, ref.n, from);
  return found.e === "syms" ? found.syms.filter(isTypeSymbol) : [];
}

export function resolveExpression(
  r: GoResolver,
  desc: Desc,
  link: GraphLink,
): Decision {
  if (desc.k === "unknown" && desc.m?.length === 1 && link.kind === "calls") {
    // A callee not described is a conversion when what is written in it
    // names a type: `(*T)(x)`, `(*p.T)(nil)` call T as `T(x)` does.
    const written = denote(r, desc.m[0]!, link.file, 0);
    if (written.e === "syms" && written.syms.every(isTypeSymbol))
      return resolveExpression(r, desc.m[0]!, link);
    return UNRESOLVED;
  }
  if (desc.k === "sel") {
    const base = denote(r, staticDesc(desc.x), link.file, 0);
    if (base.e === "unknown" && base.cause) return failed(base.cause);
    let type: TypeValue | undefined;
    if (base.e === "value") type = base.type;
    else if (base.e === "external") type = externalValue(base);
    else if (base.e === "syms" && !base.syms.every(isTypeSymbol))
      type = sameType(
        r,
        base.syms.map((symbol) => valueType(r, symbol, 1)),
      );
    if (type) return member(r, type, desc.n, link);
  }
  const entity = denote(r, desc, link.file, 0);
  if (entity.e === "unknown" && entity.cause) return failed(entity.cause);
  if (entity.e !== "syms") return UNRESOLVED;
  return link.kind === "calls"
    ? expand(r, entity.syms)
    : definite(r, entity.syms);
}

/**
 * Possible targets of calling these values: an interface method value calls one
 * of the interface's implementations, so it expands to its dispatch set; if any
 * value's set is not known, the whole call is unresolved.
 */
export function expand(r: GoResolver, syms: GraphSymbol[]): Decision {
  const specs = syms.filter(
    (symbol) => (symbol.data as { interface?: boolean } | undefined)?.interface,
  );
  if (!specs.length) return definite(r, syms);
  const ids = syms
    .filter((symbol) => !specs.includes(symbol))
    .map((symbol) => symbol.id);
  // The value's own targets, and each interface method value's dispatch:
  // every property of every part carries over.
  return combine([
    ...(ids.length ? [{ ids, definite: false }] : []),
    ...specs.map((spec) => dispatch(r, [spec], spec.name)),
  ]);
}

/** `x.name` where x has the given type. */
export function member(
  r: GoResolver,
  type: TypeValue,
  name: string,
  link: GraphLink,
): Decision {
  switch (type.kind) {
    case "project": {
      const found = selectName(r, type.syms, name, link.file);
      if (found.kind === "ambiguous")
        return {
          ids: found.syms.map((symbol) => symbol.id),
          definite: false,
        };
      // Not among the valid declarations of a type whose package (or an
      // embedded type's) has failed files: one of them may declare it.
      if (found.kind === "failed") return failed(found.cause);
      if (found.kind !== "found") return UNRESOLVED;
      const specs = found.syms.filter(
        (symbol) =>
          (symbol.data as { interface?: boolean } | undefined)?.interface,
      );
      const views = type.syms.map((symbol) => viewOf(r, symbol));
      return specs.length
        ? dispatch(
            r,
            specs,
            name,
            views.every((view) => view.iface)
              ? unique(views.flatMap((view) => view.iface!))
              : undefined,
          )
        : definite(r, found.syms);
    }
    case "tparam": {
      // Only the constraint's methods are callable; it must be among the candidates.
      if (!type.c) return UNRESOLVED;
      const constraint = typeFromRef(r, type.c, type.file, 1);
      if (constraint.kind !== "project") return UNRESOLVED;
      const found = selectName(r, constraint.syms, name, link.file);
      if (found.kind !== "found") return UNRESOLVED;
      const specs = found.syms.filter(
        (symbol) =>
          (symbol.data as { interface?: boolean } | undefined)?.interface,
      );
      return specs.length === found.syms.length
        ? dispatch(r, specs, name, constraint.syms)
        : UNRESOLVED;
    }
    case "failed":
      // The receiver's type needs a failed file: the link fails with it,
      // never a name-only set.
      return failed(type.cause);
    case "unknown":
      return link.kind === "calls" ? byName(r, name, link.file) : UNRESOLVED;
    default:
      // external, opaque, containers, func values: nothing in the project to offer.
      return UNRESOLVED;
  }
}

/**
 * A call through an interface value: the interface method plus `name` on every
 * project type that implements the receiver's static interface or cannot be ruled
 * out. `specs` are alternative declarations of the one method (merged from
 * several embedded interfaces, or build variants). Unresolved when no
 * implementation is known, or when any part of the set cannot be established.
 *
 * Closed only if provably complete with only provable members: the static
 * interface is known, sealed against outside implementers (see `sealed`), every
 * member comes from a proven implementer, and nothing was expanded through an
 * embedded interface value. Otherwise open (`external-implementers-possible`).
 */
export function dispatch(
  r: GoResolver,

  specs: GraphSymbol[],
  name: string,
  staticTypes?: GraphSymbol[],
): Decision {
  const exact =
    !!staticTypes?.length &&
    staticTypes.every(
      (type) => type.kind === "interface" && r.complete.has(type.id),
    );
  // Members come from the static interface's (possible) implementers. Without it,
  // the declaring interfaces' implementers are a superset, so the set is open.
  const sources = exact ? staticTypes : ownersOf(r, specs);
  // Layer 1: a type in a declaration-lossy package may be a member. An
  // interface with only exported methods can be implemented from any package
  // (a third package may convert); one sealed by an unexported method only
  // from a lossy package that reaches its own.
  // (A directory whose every file failed counts through its placeholder.)
  const unseen =
    r.lossyPackages.size > 0 &&
    (!sources.length ||
      sources.some(
        (iface) => !sealed(r, iface) || lossyReaches(r, pkgOf(r, iface)?.key),
      ));
  const found = implementations(r, specs, name, sources, new Set());
  if (
    !found ||
    !found.targets.some(
      (symbol) =>
        !(symbol.data as { interface?: boolean } | undefined)?.interface,
    )
  )
    // No valid member: unresolved, but its members may be unseen.
    return unseen
      ? { ids: [], definite: false, dispatch: true, unseen: true }
      : UNRESOLVED;
  // Every dispatch set is open (no-toolchain fallback): membership is a crude
  // structural match, not proven. The label still says whether a type outside
  // the project could be in it: a set the earlier rules would have closed
  // (static interface known, sealed, every member matched, nothing expanded)
  // is open for that reason alone. An unseen type of a lossy package that
  // reaches the interface is said by `unseen` (declarations-may-be-unseen),
  // not by claiming outside implementers.
  const sealedOnly =
    exact && !found.open && staticTypes.every((type) => sealed(r, type));
  return {
    ids: [...specs, ...found.targets].map((symbol) => symbol.id),
    definite: false,
    limit: DISPATCH_LIMIT,
    dispatch: true,
    ...(unseen ? { unseen: true as const } : {}),
    open: [
      sealedOnly
        ? "structural-match-unverified"
        : "external-implementers-possible",
    ],
  };
}

export function ownersOf(r: GoResolver, specs: GraphSymbol[]): GraphSymbol[] {
  const out: GraphSymbol[] = [];
  for (const spec of specs) {
    const owner = (spec.data as { owner?: string } | undefined)?.owner;
    const pkg = pkgOf(r, spec);
    const iface = pkg
      ? (r.decls.get(pkg.key)?.get(owner ?? "") ?? []).find(
          (symbol) => symbol.kind === "interface" && symbol.file === spec.file,
        )
      : undefined;
    if (iface) out.push(iface);
  }
  return out;
}

/**
 * No type outside the project can implement this interface: it has an unexported
 * method that code outside the project cannot obtain (`hiddenReachable` false).
 */
export function sealed(r: GoResolver, iface: GraphSymbol): boolean {
  const methods = interfaceMethods(r, iface);
  if (!methods) return false;
  for (const method of methods.values())
    if (
      method.access !== undefined &&
      !hiddenReachable(r, method.name, method.access)
    )
      return true;
  return false;
}
