// SPDX-License-Identifier: MIT
// Local bindings during Go extraction: live while the file is walked, then
// finalized to plain descriptions once every write is seen.
import type { Desc } from "./model.js";
import type { SyntaxNode as Node } from "../../syntax-tree.js";

/** A local variable during extraction: its declared value and every later write. */
export interface Binding {
  d: Desc;
  /** A call target hidden by an explicit signature or an index expression. */
  initializer?: Desc;
  writes: Desc[];
  /** Some write is not knowable (address taken, op-assignment, range/receive `=`). */
  opaque: boolean;
  /** The declaring identifier: its name and span. */
  name?: { name: string; start: number; end: number };
  /** A parameter, result or receiver of the enclosing function or literal. */
  parameter?: boolean;
  /** Declared with a value (not a zero value); `literal` when it is a func literal. */
  initialized?: boolean;
  literal?: boolean;
  /**
   * Declared with a named type (`var h HF`): its methods can write it
   * through an implicit `&h` the extractor does not see.
   */
  namedType?: boolean;
  /** For each write, whether it assigns a func literal. */
  literalWrites: boolean[];
}
/** Facts of a declaration, for local calls (see `localCalls`). */
export interface Declared {
  at?: Node;
  initializer?: Desc | undefined;
  parameter?: boolean;
  initialized?: boolean;
  literal?: boolean;
  namedType?: boolean;
}

/** Replaces live bindings with plain descriptions. Cycles and deep chains become `local`. */
export function finalize(desc: Desc, stack: Binding[] = []): Desc {
  const next = (item: Desc) => finalize(item, stack);
  switch (desc.k) {
    case "ref": {
      const binding = desc.b as Binding;
      if (stack.includes(binding) || stack.length > 6) return { k: "local" };
      const inner = [...stack, binding];
      const d = finalize(binding.d, inner);
      if (!binding.writes.length && !binding.opaque) return d;
      if (binding.opaque) return { k: "var", d };
      return {
        k: "var",
        d,
        alts: [
          d,
          ...distinct(binding.d, binding.writes).map((write) =>
            finalize(write, inner),
          ),
        ],
      };
    }
    case "sel":
      return { k: "sel", x: next(desc.x), n: desc.n };
    case "inst":
      return { ...desc, x: next(desc.x) };
    case "local":
      return desc.m || desc.f
        ? {
            k: "local",
            ...(desc.m ? { m: desc.m.map(next) } : {}),
            ...(desc.f
              ? {
                  f: desc.f.map((field) => ({
                    n: field.n,
                    d: next(field.d),
                  })),
                }
              : {}),
            ...(desc.sym !== undefined ? { sym: desc.sym } : {}),
          }
        : desc;
    case "unknown":
      return desc.m ? { ...desc, m: desc.m.map(next) } : desc;
    case "call":
      return {
        k: "call",
        f: next(desc.f),
        i: desc.i,
        ...(desc.b ? { b: next(desc.b) } : {}),
      };
    case "elem":
    case "key":
      return { k: desc.k, x: next(desc.x) };
    case "cont":
      return {
        k: "cont",
        e: next(desc.e),
        ...(desc.key ? { key: next(desc.key) } : {}),
        ...(desc.ch ? { ch: true } : {}),
      };
    case "func":
      return { k: "func", r: desc.r.map(next) };
    case "var":
      return desc.alts
        ? { k: "var", d: next(desc.d), alts: desc.alts.map(next) }
        : { k: "var", d: next(desc.d) };
    default:
      return desc;
  }
}
/**
 * A binding's writes without repeats, in order: the values it may hold are a
 * set, so a write described exactly like the declared value or an earlier
 * write adds nothing. Generated code (a goyacc parser's 2,744 identical
 * `sqlDollar = sqlS[...]` arms) would otherwise multiply every use's
 * description. Live bindings compare by identity.
 */
function distinct(declared: Desc, writes: readonly Desc[]): Desc[] {
  const ids = new Map<Binding, number>();
  const key = (desc: Desc) =>
    JSON.stringify(desc, (name, value: unknown) => {
      if (name !== "b" || typeof value !== "object" || value === null)
        return value;
      const binding = value as Binding;
      if (!ids.has(binding)) ids.set(binding, ids.size);
      return ids.get(binding);
    });
  const seen = new Set([key(declared)]);
  return writes.filter((write) => {
    const k = key(write);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The innermost operand of a selector/call chain, looking through bindings. */
export function rootKind(desc: Desc, depth = 0): string {
  if (depth > 12) return "unknown";
  if (desc.k === "ref") return rootKind((desc.b as Binding).d, depth + 1);
  if (desc.k === "sel" || desc.k === "elem" || desc.k === "key")
    return rootKind(desc.x, depth + 1);
  if (desc.k === "call") return rootKind(desc.f, depth + 1);
  // An anonymous struct value: its members resolve through its own symbol.
  if (desc.k === "local" && desc.sym !== undefined) return "struct";
  return desc.k;
}

/**
 * Follow immutable initializers, which refer only to earlier bindings. Check
 * every binding after the walk: an address taken or a method on a named
 * func type can hide a write. A single later assignment proves a direct
 * recursive call, but a copy could have been made before that assignment.
 */
export function localCallee(binding: Binding): "literal" | Desc | undefined {
  let current = binding;
  let hasInitializer = false;
  while (!current.parameter && !current.opaque && !current.namedType) {
    if (!current.initialized) {
      if (
        current === binding &&
        current.writes.length === 1 &&
        current.literalWrites[0]
      )
        return "literal";
      return;
    }
    if (current.writes.length) return;
    if (current.literal) return "literal";
    // Follow copies without replacing the static type used by f().Method().
    if (current.initializer) hasInitializer = true;
    const value = current.initializer ?? current.d;
    if (value.k !== "ref")
      return hasInitializer &&
        (value.k === "name" || value.k === "sel" || value.k === "inst")
        ? value
        : undefined;
    current = value.b as Binding;
  }
}

/** A returned value: a func literal, `nil`, a local variable, or anything else. */
export type ReturnedValue = "literal" | "nil" | "other" | Binding;

/**
 * The result positions at which every `return` gives a func literal or
 * `nil`, and one at least a literal: calling such a result (calling `nil`
 * panics) runs code written in the function itself.
 */
export function returnedClosures(
  returns: readonly (readonly ReturnedValue[])[],
): number[] {
  const kinds = returns.map((values) =>
    values.map((value) =>
      typeof value === "string" ? value : (localCallee(value) ?? "other"),
    ),
  );
  return (kinds[0] ?? []).flatMap((_, index) =>
    kinds.every(
      (values) => values[index] === "literal" || values[index] === "nil",
    ) && kinds.some((values) => values[index] === "literal")
      ? [index]
      : [],
  );
}
