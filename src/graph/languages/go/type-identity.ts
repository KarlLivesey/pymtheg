// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import type { TypeTerm } from "./model.js";

/** A type's identity (see `GoResolver.identity`). */
export type Identity =
  | { k: "u" }
  /** `ext`: declared outside the project (it may be an alias of anything). */
  | { k: "n"; id: string; a: Identity[]; ext?: true }
  | { k: "ptr" | "sl"; e: Identity }
  | { k: "ar"; len: string | null; e: Identity }
  | { k: "map"; key: Identity; e: Identity }
  | { k: "ch"; d: "b" | "s" | "r"; e: Identity }
  | { k: "fn"; p: Identity[]; r: Identity[]; v: boolean }
  | {
      k: "st";
      f: { n: string; x: boolean; t: Identity; g: string | null }[];
    }
  /** Methods by (qualified) name, sorted: a type set ignores order. */
  | { k: "if"; m: [string, Identity][] };
export const UNKNOWN_IDENTITY: Identity = { k: "u" };
/** Predeclared aliases: `byte` is `uint8`, `rune` is `int32` (`any` is `interface{}`). */
export const PREDECLARED_ALIASES: { [name: string]: string } = {
  byte: "uint8",
  rune: "int32",
};

/**
 * Go type identity over two identities: true only when proven identical, false
 * only when proven different, undefined otherwise. A difference anywhere proves
 * difference; otherwise anything unknown leaves the answer unknown.
 */
export function identical(a: Identity, b: Identity): boolean | undefined {
  if (a.k === "u" || b.k === "u") return undefined;
  if (a.k !== b.k)
    // An external named type may be an alias of a literal.
    return (a.k === "n" && a.ext) || (b.k === "n" && b.ext) ? undefined : false;
  /** Every pair identical; `start`: what is already known (undefined: unknown). */
  const all = (
    pairs: [Identity, Identity][],
    start: boolean | undefined,
  ): boolean | undefined => {
    let result = start;
    for (const [x, y] of pairs) {
      const same = identical(x, y);
      if (same === false) return false;
      if (same === undefined) result = undefined;
    }
    return result;
  };
  const zip = (x: Identity[], y: Identity[]) =>
    x.map((item, index) => [item, y[index]!] as [Identity, Identity]);
  switch (a.k) {
    case "n": {
      const other = b as typeof a;
      if (a.id !== other.id) return a.ext || other.ext ? undefined : false;
      if (a.a.length !== other.a.length) return false;
      return all(zip(a.a, other.a), true);
    }
    case "ptr":
    case "sl":
      return identical(a.e, (b as typeof a).e);
    case "ar": {
      const other = b as typeof a;
      const length =
        a.len === null || other.len === null ? undefined : a.len === other.len;
      if (length === false) return false;
      return all([[a.e, other.e]], length);
    }
    case "map": {
      const other = b as typeof a;
      return all(
        [
          [a.key, other.key],
          [a.e, other.e],
        ],
        true,
      );
    }
    case "ch": {
      const other = b as typeof a;
      if (a.d !== other.d) return false;
      return identical(a.e, other.e);
    }
    case "fn": {
      const other = b as typeof a;
      if (
        a.p.length !== other.p.length ||
        a.r.length !== other.r.length ||
        a.v !== other.v
      )
        return false;
      return all([...zip(a.p, other.p), ...zip(a.r, other.r)], true);
    }
    case "st": {
      const other = b as typeof a;
      if (a.f.length !== other.f.length) return false;
      let tags: boolean | undefined = true;
      for (const [index, field] of a.f.entries()) {
        const peer = other.f[index]!;
        if (field.n !== peer.n || field.x !== peer.x) return false;
        if (field.g === null || peer.g === null) tags = undefined;
        else if (field.g !== peer.g) return false;
      }
      return all(
        a.f.map((field, index) => [field.t, other.f[index]!.t]),
        tags,
      );
    }
    case "if": {
      const other = b as typeof a;
      if (a.m.length !== other.m.length) return false;
      if (a.m.some(([key], index) => key !== other.m[index]![0])) return false;
      return all(
        a.m.map(([, sig], index) => [sig, other.m[index]![1]]),
        true,
      );
    }
  }
}

/**
 * The crude, over-inclusive signature test: the same number of results, and of
 * parameters unless either is variadic, where both signatures are known.
 */
/** A method declared with its own type parameters (`func (T) M[U any]()`). */
export function ownTypeParameters(method: GraphSymbol): boolean {
  return (
    method.kind === "method" &&
    !!(method.data as { generic?: boolean } | undefined)?.generic
  );
}

export function countsMatch(a: GraphSymbol, b: GraphSymbol): boolean {
  const x = (a.data as { sig?: TypeTerm } | undefined)?.sig;
  const y = (b.data as { sig?: TypeTerm } | undefined)?.sig;
  if (x?.k !== "fn" || y?.k !== "fn") return true;
  if (x.r.length !== y.r.length) return false;
  return !!x.v || !!y.v || x.p.length === y.p.length;
}
