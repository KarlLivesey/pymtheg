// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import { type Desc, TYPE_KINDS, type TypeRef } from "./model.js";
import {
  externalType,
  externalValue,
  isTypeSymbol,
  staticDesc,
  type TypeValue,
  unique,
  UNKNOWN,
} from "./resolver-types.js";
import { calledVariants } from "./resolve-build.js";
import { denote } from "./resolve-denote.js";
import { lookupName, scopeLookup } from "./resolve-scope.js";
import { stdTypeNamed } from "./resolve-std.js";
import { cut, kept, over } from "./resolve-memo.js";
import type { GoResolver } from "./resolve.js";

export function typeFromRef(
  r: GoResolver,
  ref: TypeRef,
  from: string,
  depth: number,
): TypeValue {
  if (over(r, depth)) return cut(r, UNKNOWN);
  if (ref.l !== undefined) {
    // A function-local type: its symbol in the same file (scope resolved at parse).
    const local = r.localTypes.get(`${from}\u0000${ref.l}`);
    return local ? typeSyms(r, [local], depth + 1) : UNKNOWN;
  }
  if (ref.q === "") {
    // A predeclared type name, unless a package declaration shadows it.
    const declared = lookupName(r, ref.n, from);
    if (declared.e === "syms" && declared.syms.every(isTypeSymbol))
      return typeSyms(r, declared.syms, depth + 1);
    if (declared.e === "unknown" && declared.cause)
      return { kind: "failed", cause: declared.cause };
    return declared.e === "unknown"
      ? { kind: "external", name: ref.n, shadowable: true }
      : declared.e === "none" && ref.n === "error"
        ? {
            kind: "external",
            name: ref.n,
            std: { k: "named", pkg: "builtin", name: "error" },
          }
        : { kind: "external", name: ref.n };
  }
  const key = `t\u0000${from}\u0000${ref.q ?? ""}\u0000${ref.n}`;
  return kept(r, r.memo, key, depth, UNKNOWN, () => {
    if (ref.q !== undefined) {
      const base = lookupName(r, ref.q, from);
      // A qualifier that is no project import can only be an external import
      // (a valid file's imports are all known).
      const std = stdTypeNamed(r, ref.q, ref.n, from);
      if (base.e === "none" || base.e === "external")
        return {
          kind: "external",
          name: `${ref.q}.${ref.n}`,
          ...(std && base.e === "none" ? { std } : {}),
          written: true,
        };
      if (base.e === "unknown" && base.cause)
        return { kind: "failed", cause: base.cause };
      if (base.e === "pkg") {
        const reader = r.files.get(from);
        const found = reader
          ? scopeLookup(r, base.pkgs, ref.n, reader, true)
          : { syms: [], cause: [] };
        return !base.pkgs.length
          ? {
              kind: "external",
              name: `${base.path}.${ref.n}`,
              ...(std ? { std } : {}),
              written: true,
            }
          : found.cause.length
            ? { kind: "failed", cause: found.cause }
            : typeSyms(r, found.syms, depth + 1);
      }
      return UNKNOWN;
    }
    const found = lookupName(r, ref.n, from);
    if (found.e === "syms") return typeSyms(r, found.syms, depth + 1);
    if (found.e === "external") return { kind: "external", name: ref.n };
    if (found.e === "unknown" && found.cause)
      return { kind: "failed", cause: found.cause };
    return UNKNOWN;
  });
}

/** Follows aliases; non-type symbols give an unknown type. */
export function typeSyms(
  r: GoResolver,
  syms: GraphSymbol[],
  depth: number,
): TypeValue {
  if (over(r, depth)) return cut(r, UNKNOWN);
  const out: GraphSymbol[] = [];
  for (const symbol of syms) {
    if (!TYPE_KINDS.has(symbol.kind)) return UNKNOWN;
    if (
      symbol.kind === "alias" &&
      (symbol.data as { shape?: string } | undefined)?.shape
    ) {
      out.push(symbol); // an alias of a struct/interface literal
      continue;
    }
    if (symbol.kind === "alias") {
      const data = (symbol.data ?? {}) as {
        underlying?: TypeRef;
        underlyingPointer?: boolean;
      };
      // `type A = *T`: a value of A is a *T, whose method calls resolve on T
      // (pointer method sets are kept where they matter: embedding, through
      // `aliasPointer`, and defined types over A, which are unknown in `view`).
      if (!data.underlying) return UNKNOWN;
      // A cycle on this route: unknown here, not necessarily on another.
      if (r.aliasesFollowed.has(symbol.id)) return cut(r, UNKNOWN);
      r.aliasesFollowed.add(symbol.id);
      let target: TypeValue;
      try {
        // The alias's target is part of its declaration: the next
        // declaration it names is the hop (`typeSyms`).
        target = typeFromRef(r, data.underlying, symbol.file, depth);
      } finally {
        r.aliasesFollowed.delete(symbol.id);
      }
      if (target.kind !== "project")
        return syms.length > 1 ? variantsStd(r, target, syms, depth) : target;
      out.push(...target.syms);
    } else out.push(symbol);
  }
  return out.length ? { kind: "project", syms: unique(out) } : UNKNOWN;
}

/**
 * A type name declared in several build variants, one of which is an alias
 * of an external type (C-17): the standard-library type only when every
 * variant is an alias of that same standard-library type; otherwise the
 * value keeps no standard-library type (its members stay unresolved).
 * Other decisions see the first alias's external target, as before.
 */
export function variantsStd(
  r: GoResolver,

  target: TypeValue,
  syms: GraphSymbol[],
  depth: number,
): TypeValue {
  if (target.kind !== "external" || !target.std) return target;
  const std = JSON.stringify(target.std);
  const agree = syms.every((symbol) => {
    const data = (symbol.data ?? {}) as {
      underlying?: TypeRef;
      shape?: string;
    };
    if (symbol.kind !== "alias" || data.shape || !data.underlying) return false;
    const other = typeFromRef(r, data.underlying, symbol.file, depth);
    return other.kind === "external" && JSON.stringify(other.std) === std;
  });
  if (agree) return target;
  const { std: _dropped, ...rest } = target;
  void _dropped;
  return rest;
}

/** The type of a value description evaluated in `file`. */
export function typeOf(
  r: GoResolver,
  desc: Desc,
  file: string,
  depth: number,
): TypeValue {
  if (over(r, depth)) return cut(r, UNKNOWN);
  // The parts of one written expression are not hops; a declaration it
  // names is (`valueType`).
  const entity = denote(r, staticDesc(desc), file, depth);
  if (entity.e === "value") return entity.type;
  if (entity.e === "external") return externalValue(entity);
  if (entity.e === "unknown" && entity.cause)
    return { kind: "failed", cause: entity.cause };
  if (entity.e === "syms")
    return sameType(
      r,
      entity.syms.map((symbol) => valueType(r, symbol, depth + 1)),
    );
  return UNKNOWN;
}

/** Type of a variable, constant or field symbol, evaluated in its own file. */
export function valueType(
  r: GoResolver,
  symbol: GraphSymbol,
  depth: number,
): TypeValue {
  if (over(r, depth)) return cut(r, UNKNOWN);
  // C-67: kept by symbol (it is evaluated in its own file); the step into
  // the symbol's declaration is the hop its callers count.
  return kept(r, r.values, `v\u0000${symbol.id}`, depth, UNKNOWN, () => {
    const data = (symbol.data ?? {}) as { d?: Desc; t?: TypeRef; v?: Desc };
    if (symbol.kind === "field") {
      if (data.v) return typeOf(r, data.v, symbol.file, depth);
      if (data.t) return typeFromRef(r, data.t, symbol.file, depth);
    }
    if ((symbol.kind === "var" || symbol.kind === "const") && data.d)
      return typeOf(r, data.d, symbol.file, depth);
    return UNKNOWN;
  });
}

export function sameType(r: GoResolver, values: TypeValue[]): TypeValue {
  if (!values.length) return UNKNOWN;
  // Any alternative that needs a failed file makes the whole value fail.
  const failed = values.flatMap((value) =>
    value.kind === "failed" ? value.cause : [],
  );
  if (failed.length) return { kind: "failed", cause: unique(failed).sort() };
  if (values.length === 1) return values[0]!;
  const keyOf = (value: TypeValue) =>
    value.kind === "project"
      ? value.syms
          .map((symbol) => symbol.id)
          .sort()
          .join(",")
      : value.kind === "external"
        ? `x:${value.name}`
        : `${value.kind}:${JSON.stringify(value)}`;
  const first = keyOf(values[0]!);
  if (!values.every((value) => keyOf(value) === first)) return UNKNOWN;
  // The same external name: its standard-library type only when every
  // alternative proves the same one (C-17).
  const head = values[0]!;
  if (head.kind === "external" && head.std) {
    const std = JSON.stringify(head.std);
    if (
      !values.every(
        (value) =>
          value.kind === "external" && JSON.stringify(value.std) === std,
      )
    ) {
      const { std: _dropped, ...rest } = head;
      void _dropped;
      return rest;
    }
  }
  return head;
}

/**
 * The container a value of these named types is, for its elements and keys:
 * a defined type written as a container literal (`type R []T`), or over
 * another named type that is one (`type S R`). Build variants must agree.
 * Anything else (a struct, an interface, an external underlying type that is
 * not proved a container) is unknown.
 */
export function underlyingContainer(
  r: GoResolver,
  syms: GraphSymbol[],
  depth: number,
): TypeValue {
  if (over(r, depth)) return cut(r, UNKNOWN);
  return sameType(
    r,
    syms.map((symbol) => {
      if (symbol.kind !== "type") return UNKNOWN;
      const data = (symbol.data ?? {}) as { v?: Desc; underlying?: TypeRef };
      if (data.v?.k === "cont") return typeOf(r, data.v, symbol.file, depth);
      if (!data.underlying) return UNKNOWN;
      const next = typeFromRef(r, data.underlying, symbol.file, depth);
      return next.kind === "project"
        ? underlyingContainer(r, next.syms, depth + 1)
        : next.kind === "failed"
          ? next
          : UNKNOWN;
    }),
  );
}

export function callResult(
  r: GoResolver,

  desc: Extract<Desc, { k: "call" }>,
  from: string,
  depth: number,
): TypeValue {
  const callee = denote(r, desc.f, from, depth);
  if (callee.e === "external") {
    const name = `${callee.name}()`;
    if (callee.std?.t === "type" && desc.i === 0) {
      // A conversion writes the type in project source, as a declaration does.
      return { kind: "external", name, std: callee.std.type, written: true };
    }
    const std = callee.std;
    if (std?.t === "value" && std.type.k === "func")
      return externalType(name, std.type.results[desc.i]);
    return externalType(
      name,
      std?.t === "func" ? std.results[desc.i] : undefined,
    );
  }
  if (callee.e === "unknown" && callee.cause)
    return { kind: "failed", cause: callee.cause };
  // The builtin itself (no declaration shadows the name): its evident result.
  if (callee.e === "none")
    return desc.b ? typeOf(r, desc.b, from, depth) : UNKNOWN;
  if (callee.e === "value") return funcResult(r, callee.type, desc.i, depth);
  if (callee.e !== "syms") return UNKNOWN;
  if (callee.syms.every(isTypeSymbol))
    return typeSyms(r, callee.syms, depth + 1);
  const callees = calledVariants(r, callee.syms, from);
  if (!callees) return UNKNOWN;
  const results = callees.map((symbol) => {
    if (symbol.kind === "function" || symbol.kind === "method") {
      const data = (symbol.data ?? {}) as { results?: Desc[] };
      const result = data.results?.[desc.i];
      return result ? typeOf(r, result, symbol.file, depth + 1) : UNKNOWN;
    }
    // A func-typed variable or field.
    return funcResult(r, valueType(r, symbol, depth + 1), desc.i, depth);
  });
  return sameType(r, results);
}

/** Result `i` of calling a value of this type: a literal or a named func type. */
export function funcResult(
  r: GoResolver,
  type: TypeValue,
  i: number,
  depth: number,
): TypeValue {
  if (type.kind === "func") {
    const result = type.r[i];
    return result ? typeOf(r, result, type.file, depth + 1) : UNKNOWN;
  }
  if (type.kind === "project")
    return sameType(
      r,
      type.syms.map((symbol) => {
        const fn = (symbol.data as { fn?: Desc[] } | undefined)?.fn;
        const result = fn?.[i];
        return result ? typeOf(r, result, symbol.file, depth + 1) : UNKNOWN;
      }),
    );
  if (type.kind === "external" && type.std?.k === "func")
    return externalType(`${type.name}()`, type.std.results[i]);
  return type.kind === "external" || type.kind === "failed" ? type : UNKNOWN;
}
