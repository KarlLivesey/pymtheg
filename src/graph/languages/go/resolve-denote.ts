// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import type { Desc, TypeRef, TypeTerm } from "./model.js";
import {
  type Entity,
  isTypeSymbol,
  MAX_DEPTH,
  NONE,
  OPAQUE,
  staticDesc,
  stdItem,
  stdProjectParameter,
  unique,
  UNKNOWN,
} from "./resolver-types.js";
import { namedDeclaration } from "./resolve-identity.js";
import { lookupName, scopeLookup } from "./resolve-scope.js";
import { selectName } from "./resolve-select.js";
import {
  embeddedMember,
  stdQualified,
  stdSelect,
  withStd,
} from "./resolve-std.js";
import {
  callResult,
  sameType,
  typeFromRef,
  typeOf,
  typeSyms,
  underlyingContainer,
  valueType,
} from "./resolve-typeof.js";
import type { GoResolver } from "./resolve.js";

/** What an expression denotes: a package, declarations, an external thing, or a typed value. */
export function denote(
  r: GoResolver,
  desc: Desc,
  from: string,
  depth: number,
): Entity {
  // C-67: the parts of one written expression are not hops: `depth` passes
  // unchanged to them, and grows only where a step enters a declaration.
  switch (desc.k) {
    case "name":
      return lookupName(r, desc.n, from);
    case "val":
      return { e: "value", type: typeFromRef(r, desc.t, from, depth) };
    case "cont":
      return {
        e: "value",
        type: {
          kind: "cont",
          e: desc.e,
          ...(desc.key ? { key: desc.key } : {}),
          ...(desc.ch ? { ch: true } : {}),
          file: from,
        },
      };
    case "func":
      return { e: "value", type: { kind: "func", r: desc.r, file: from } };
    case "tval":
      return {
        e: "value",
        type: desc.c
          ? { kind: "tparam", c: desc.c, file: from }
          : { kind: "tparam", file: from },
      };
    case "opaque":
      return { e: "value", type: OPAQUE };
    case "local":
      // An anonymous struct: its own local struct symbol (in this file).
      return desc.sym !== undefined
        ? {
            e: "value",
            type: typeFromRef(r, { n: desc.sym, l: desc.sym }, from, depth),
          }
        : { e: "value", type: UNKNOWN };
    case "elem":
    case "key": {
      let container = typeOf(r, desc.x, from, depth);
      // A defined type over a container literal (`type R map[string][]T`).
      if (container.kind === "project")
        container = underlyingContainer(r, container.syms, depth + 1);
      if (container.kind === "external") {
        const { std, ...rest } = container;
        // A project-written iterator or one returned with parameter-dependent
        // arguments may yield checkout values. Concrete library iterators
        // keep their external range variables.
        if (
          std?.k === "named" &&
          std.pkg === "iter" &&
          (container.written || std.parametric)
        )
          return { e: "value", type: UNKNOWN };
        const item = std && stdItem(std, desc.k === "key");
        if (stdProjectParameter(item)) return { e: "value", type: UNKNOWN };
        return { e: "value", type: item ? { ...rest, std: item } : rest };
      }
      if (container.kind === "failed") return { e: "value", type: container };
      if (container.kind === "cont") {
        // A single range variable over a channel is its element.
        const item =
          desc.k === "key" && !container.ch ? container.key : container.e;
        if (item)
          return {
            e: "value",
            type: typeOf(r, item, container.file, depth + 1),
          };
        // The key of a slice, array or string is an int.
        return { e: "value", type: { kind: "external", name: "int" } };
      }
      return { e: "value", type: UNKNOWN };
    }
    case "var": {
      // The declaration fixes the static type; a func value's identity needs every write.
      const declared = denote(r, desc.d, from, depth);
      if (declared.e !== "syms" || declared.syms.every(isTypeSymbol))
        return declared;
      if (!desc.alts) return NONE;
      const syms: GraphSymbol[] = [];
      for (const alt of desc.alts) {
        const value = denote(r, alt, from, depth);
        if (value.e !== "syms") return NONE;
        syms.push(...value.syms);
      }
      return { e: "syms", syms: unique(syms) };
    }
    case "call":
      return { e: "value", type: callResult(r, desc, from, depth) };
    case "inst": {
      // A function call or type conversion can name the declaration.
      // Calling an element never calls the container itself.
      const base = denote(r, desc.x, from, depth);
      if (base.e === "unknown") return base;
      return base.e === "syms" &&
        base.syms.every(
          (symbol) =>
            symbol.kind === "function" ||
            symbol.kind === "method" ||
            isTypeSymbol(symbol),
        )
        ? base
        : NONE;
    }
    case "sel":
      return select(r, desc, from, depth);
    case "unknown": {
      // A call whose callee is not described (`(*p.T)(x)`, `(<-fc)()`):
      // the value of calling what is written, as the backstop reads it.
      if (desc.m?.length !== 1) return { e: "value", type: UNKNOWN };
      const written = desc.m[0]!;
      if (desc.p !== undefined) {
        // A conversion `(*T)(x)` is a `*T`: its members are T's. Under more
        // than one `*`, or when T is itself a pointer type (`type A = *T`,
        // `type P *T`), the value has no members to follow.
        const named = denote(r, written, from, depth);
        if (named.e === "syms" && named.syms.every(isTypeSymbol))
          return {
            e: "value",
            type:
              desc.p === 1 && !pointerTypeName(r, written, named.syms, from)
                ? typeSyms(r, named.syms, depth + 1)
                : UNKNOWN,
          };
      }
      return denote(r, { k: "call", f: written, i: 0 }, from, depth);
    }
    default:
      return { e: "value", type: UNKNOWN };
  }
}

/** `fields`: a selected field as its symbol, not its value (the backstop). */
export function select(
  r: GoResolver,

  desc: Extract<Desc, { k: "sel" }>,
  from: string,
  depth: number,
  fields = false,
): Entity {
  const base = denote(r, staticDesc(desc.x), from, depth);
  if (base.e === "pkg") {
    if (!base.pkgs.length)
      return withStd(
        r,
        { e: "external", name: `${base.path}.${desc.n}` },
        stdQualified(r, desc, from, base.path),
      );
    const reader = r.files.get(from);
    if (!reader) return NONE;
    // Not among the package's valid files, which has failed files: those are
    // the cause (any of them might have declared it).
    const found = scopeLookup(r, base.pkgs, desc.n, reader, true);
    if (found.cause.length) return { e: "unknown", cause: found.cause };
    return { e: "syms", syms: found.syms };
  }
  if (base.e === "external") {
    const std = base.std?.t === "value" ? base.std.type : undefined;
    if (stdProjectParameter(std)) return NONE;
    return withStd(
      r,
      { e: "external", name: `${base.name}.${desc.n}` },
      std ? stdSelect(r, std, desc.n, from) : undefined,
    );
  }
  if (base.e === "unknown") return base.cause ? base : NONE;
  // `q.X` with q neither local nor declared in the package: q can only be one of
  // this file's imports; not a project import, so it is external.
  if (base.e === "none")
    return desc.x.k === "name"
      ? withStd(
          r,
          { e: "external", name: `${desc.x.n}.${desc.n}` },
          stdQualified(r, desc, from),
        )
      : NONE;
  if (base.e === "syms" && base.syms.every(isTypeSymbol)) {
    // Method expression T.M / (*T).M.
    const type = typeSyms(r, base.syms, depth + 1);
    if (type.kind === "external")
      return { e: "external", name: `${type.name}.${desc.n}` };
    if (type.kind === "failed") return { e: "unknown", cause: type.cause };
    if (type.kind !== "project") return NONE;
    const found = selectName(r, type.syms, desc.n, from);
    if (found.kind === "failed") return { e: "unknown", cause: found.cause };
    return found.kind === "found" ? { e: "syms", syms: found.syms } : NONE;
  }
  const type =
    base.e === "value"
      ? base.type
      : sameType(
          r,
          base.syms.map((symbol) => valueType(r, symbol, depth + 1)),
        );
  if (type.kind === "external")
    return withStd(
      r,
      { e: "external", name: `${type.name}.${desc.n}` },
      type.std ? stdSelect(r, type.std, desc.n, from) : undefined,
    );
  if (type.kind === "failed") return { e: "unknown", cause: type.cause };
  if (type.kind !== "project") return NONE;
  const found = selectName(r, type.syms, desc.n, from);
  if (found.kind === "failed") return { e: "unknown", cause: found.cause };
  // Keep an embedded library method's results for the next selector.
  if (!fields && found.kind === "unknown") {
    const method = embeddedMember(r, type.syms, desc.n, from);
    if (method?.kind === "method") {
      return {
        e: "external",
        name: `${method.ownerPkg}.${method.ownerType}.${method.name}`,
        std: { t: "func", results: method.results ?? [] },
      };
    }
  }
  if (found.kind !== "found") return NONE;
  if (!fields && found.syms.every((symbol) => symbol.kind === "field"))
    return {
      e: "value",
      type: sameType(
        r,
        found.syms.map((symbol) => valueType(r, symbol, depth + 1)),
      ),
    };
  return { e: "syms", syms: found.syms };
}

/**
 * Does this written type name, followed through its chain of aliases, denote
 * a pointer type (`type A = *T`, `type B = A`)? Cycle-safe.
 */
/** Does this written type name (a name or `q.Name`) denote a pointer type? */
export function pointerTypeName(
  r: GoResolver,

  written: Desc,
  syms: GraphSymbol[],
  from: string,
): boolean {
  if (
    syms.some(
      (symbol) =>
        (symbol.data as { underlyingPointer?: boolean } | undefined)
          ?.underlyingPointer,
    )
  )
    return true;
  const ref: TypeRef | undefined =
    written.k === "name"
      ? { n: written.n }
      : written.k === "sel" && written.x.k === "name"
        ? { q: written.x.n, n: written.n }
        : undefined;
  // Not a name the alias chain can be followed from: not proven otherwise.
  return ref ? aliasPointer(r, ref, from) : true;
}

export function aliasPointer(
  r: GoResolver,
  ref: TypeRef,
  from: string,
): boolean {
  if (ref.l !== undefined || ref.q === "") return false;
  let term: TypeTerm =
    ref.q === undefined ? { k: "n", n: ref.n } : { k: "n", n: ref.n, q: ref.q };
  let file = from;
  const seen = new Set<string>();
  for (let step = 0; step <= MAX_DEPTH; step++) {
    if (term.k === "ptr") return true;
    if (term.k !== "n") return false;
    const symbol = namedDeclaration(r, term, file);
    if (!symbol || symbol.kind !== "alias" || seen.has(symbol.id)) return false;
    seen.add(symbol.id);
    const target = (symbol.data as { target?: TypeTerm } | undefined)?.target;
    if (!target) return false;
    term = target;
    file = symbol.file;
  }
  return false;
}
