// SPDX-License-Identifier: MIT
import { LOCAL_CALLS } from "../../link-kinds.js";
import type { GraphLink, GraphSymbol } from "../../types.js";
import type { Desc, TypeRef } from "./model.js";
import {
  AMBIGUOUS_IMPORT,
  combine,
  type Decision,
  failed,
  UNRESOLVED,
} from "./decision.js";
import {
  exported,
  isTypeSymbol,
  staticDesc,
  type TypeValue,
} from "./resolver-types.js";
import { denote } from "./resolve-denote.js";
import { receiverType } from "./resolve-library.js";
import { byName } from "./resolve-reach.js";
import {
  importTargets,
  lookupName,
  packageDecl,
  scopeLookup,
} from "./resolve-scope.js";
import { selectName } from "./resolve-select.js";
import { typeFromRef } from "./resolve-typeof.js";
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
    case LOCAL_CALLS:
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
    if (
      desc.m[0]!.k === "localtype" ||
      (written.e === "syms" && written.syms.every(isTypeSymbol))
    )
      return resolveExpression(r, desc.m[0]!, link);
    // `f(x)(y)`: the callee is a call's result, held in no variable.
    if (desc.m[0]!.k === "call" && desc.p === undefined)
      return returnedClosure(r, desc.m[0], link, false);
    return UNRESOLVED;
  }
  if (desc.k === "sel") {
    const base = denote(r, staticDesc(desc.x), link.file, 0);
    if (base.e === "unknown" && base.cause) return failed(base.cause);
    const type = receiverType(r, base);
    if (type) return member(r, type, desc.n, link);
  }
  if (desc.k === "localtype" && desc.sym !== undefined) {
    // A type declared in a function: its uses are in the same file.
    const type = r.localTypes.get(`${link.file}\u0000${desc.sym}`);
    return type ? definite(r, [type]) : UNRESOLVED;
  }
  if (desc.k === "call" && link.kind === "calls")
    return returnedClosure(r, desc, link, true);
  const entity = denote(r, desc, link.file, 0);
  if (entity.e === "unknown" && entity.cause) return failed(entity.cause);
  if (entity.e !== "syms") return UNRESOLVED;
  if (link.kind !== "calls") return definite(r, entity.syms);
  const decision = expand(r, entity.syms);
  // A local whose every write is known (`alts`): each written value is what
  // the call runs at some point, so the call resolves to all of them.
  return desc.k === "var" && desc.alts && decision.ids.length
    ? { ...decision, all: true }
    : decision;
}

/**
 * A call of a function's result (`stop := start(); stop()`), when the
 * function gives a func literal of its own there at every `return`: the code
 * that runs is written in that function, as for a call through a local that
 * holds a literal (`localBinding`). `held`: the result is in a variable
 * nothing assigns again, but a pointer method of its type could.
 */
function returnedClosure(
  r: GoResolver,
  desc: Desc & { k: "call" },
  link: GraphLink,
  held: boolean,
): Decision {
  // A declared function, by name: not what another value or closure returns.
  const { f, i } = desc;
  if (f.k !== "name" && f.k !== "sel" && f.k !== "inst") return UNRESOLVED;
  const makers = resolveExpression(r, f, link);
  if (!makers.definite || !makers.ids.length) return UNRESOLVED;
  for (const id of makers.ids) {
    const data = r.symbolsById.get(id)?.data as
      | { closures?: number[]; results?: Desc[] }
      | undefined;
    if (!data?.closures?.includes(i)) return UNRESOLVED;
    if (held && data.results?.[i]?.k !== "func") return UNRESOLVED;
  }
  r.closures.add(link.id);
  return makers;
}

/**
 * Targets of calling these values: an interface method value calls the
 * interface method; if any value's set is not known, the whole call is
 * unresolved.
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
    ...specs.map((spec) => dispatch(r, [spec])),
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
      if (specs.length) return dispatch(r, specs);
      // Several declarations: each configuration's one answer (build
      // variants of the type or of a promotion path), all real targets.
      return found.syms.length > 1
        ? { ...definite(r, found.syms), all: true }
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
        ? dispatch(r, specs)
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
 * A call through an interface value (or a type parameter, through its
 * constraint): it calls the interface method, so it resolves definitely to
 * that method's declarations `specs` (one, or the same method merged from
 * several embedded interfaces, or build variants of it). The types that
 * implement the interface are separate `implements` links; which one runs
 * is not part of the call.
 */
export function dispatch(r: GoResolver, specs: GraphSymbol[]): Decision {
  return { ...definite(r, specs), all: true };
}
