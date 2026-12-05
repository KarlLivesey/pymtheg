// SPDX-License-Identifier: MIT
/** Methods of a type parameter's bound traits. */
import type { GraphSymbol } from "../../types.js";
import { splitArguments } from "./resolve-arguments.js";
import {
  compact,
  data,
  str,
  unique,
  withoutLifetimes,
} from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { itemPresence } from "./resolve-lazy.js";
import { scopedMembers } from "./resolve-members.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data, Found, Method, Place } from "./resolve-types.js";
import { declarationPlace } from "./resolve-typing-steps.js";

/** How a method takes `self`: by value, `&self`, `&mut self`, or another form. */
export function receiverForm(m: GraphSymbol): string {
  const s = compact(str(data(m).receiverKind).replace(/'\w+\s*/g, ""));
  return s.startsWith("&mut")
    ? "mutable"
    : s.startsWith("&")
      ? "shared"
      : ["self", "mutself"].includes(s)
        ? "owned"
        : "unknown";
}

/**
 * A method call on a value whose type is a type parameter (`v: &V` with
 * `V: Visitor`). The bounds in scope are the parameter's own candidates and
 * come before any trait merely in scope at the same probe step (Reference,
 * "Method call expressions"; confirmed with rustc 1.98). A method of one
 * checkout bound trait or supertrait, taking `self` the way the receiver is
 * held, is found at the first step; another bound offering the same name
 * there would make the call ambiguous (E0034), so it is the target.
 * Later steps can meet a blanket trait in scope first, so they stay open.
 */
export function boundMethod(
  st: RustResolver,
  d: Data,
  loc: Place,
): Found | undefined {
  const bounds = (d.receiverBounds ?? []) as string[][];
  const name = compact(str(d.method));
  const borrow = str(d.receiverBorrow);
  if (!bounds.length || !["owned", "shared", "mutable"].includes(borrow))
    return undefined;
  const traits = new Set<GraphSymbol>();
  const visit = (path: string, place: Place, scope: string) => {
    const f = find(st, path, place, scope, "type");
    const t = f.symbols[0];
    if (
      !t ||
      !f.complete ||
      f.failedFiles?.length ||
      unique(f.symbols).length !== 1 ||
      t.kind !== "trait" ||
      traits.has(t) ||
      itemPresence(st, t).length
    )
      return;
    traits.add(t);
    const at = declarationPlace(st, t);
    if (at)
      for (const s of (data(t).supertraits ?? []) as string[])
        visit(s, at, str(data(t).scope));
  };
  for (const [path, scope] of bounds) visit(path!, loc, scope!);
  const found = unique(
    [...traits].flatMap((t) =>
      scopedMembers(st, t).filter(
        (m) => m.name === name && data(m).receiverKind !== "none",
      ),
    ),
  );
  const m = found[0];
  if (
    found.length !== 1 ||
    !m ||
    receiverForm(m) !== borrow ||
    itemPresence(st, m).length ||
    st.failedFiles.has(m.file)
  )
    return undefined;
  const arity = data(m).arity;
  const count = Number(d.argumentCount) + 1;
  if (
    typeof arity === "number" &&
    (arity < Number(d.argumentMinimum ?? d.argumentCount) + 1 ||
      Number(data(m).arityMinimum ?? arity) > count)
  )
    return undefined;
  return { symbols: [m], complete: true };
}

/**
 * The bounds of a method's generic impl (`impl<B: Backend> Terminal<B>`)
 * hold for a call made inside another impl whose own parameters are the
 * receiver's arguments, when that impl declares each of them: the same trait
 * on the matching parameter, and `Sized` unless the method's impl relaxes it.
 * Inside an impl its predicates are assumptions, so the candidate is not
 * dropped (rustc 1.98).
 */
export function callerImplProvesBounds(
  st: RustResolver,
  m: Method,
  typeName: string,
  callerImplKey: string,
): boolean {
  const impl = st.byLocalKey.get(m.implKey),
    caller = st.byLocalKey.get(callerImplKey);
  if (!m.universal || impl?.kind !== "impl" || caller?.kind !== "impl")
    return false;
  const own = predicatesOf(impl),
    theirs = predicatesOf(caller),
    at = declarationPlace(st, caller);
  const raw = withoutLifetimes(typeName);
  const args = raw.includes("<")
    ? splitArguments(st, raw.slice(raw.indexOf("<")))?.map(compact)
    : undefined;
  const params = m.generics.filter((g) => !g.startsWith("'"));
  const callerParams = new Set(
    ((data(caller).generics ?? []) as string[]).map(compact),
  );
  if (!own || !theirs || !at || !args || args.length !== params.length)
    return false;
  const sameTrait = (a: string, b: string) => {
    const x = find(st, a, m.declarationPlace, str(data(impl).scope), "type"),
      y = find(st, b, at, str(data(caller).scope), "type");
    const t = x.symbols[0];
    return (
      !!t &&
      t.kind === "trait" &&
      x.complete &&
      y.complete &&
      !x.failedFiles?.length &&
      !y.failedFiles?.length &&
      unique(x.symbols).length === 1 &&
      unique(y.symbols).length === 1 &&
      y.symbols[0] === t &&
      !itemPresence(st, t).length
    );
  };
  return params.every((p, i) => {
    const q = args[i]!;
    const bounds = own.bounds.filter(([name]) => name === p);
    const sized = !own.unsized.includes(p);
    if (!bounds.length && !sized) return true;
    if (!callerParams.has(q) || (sized && theirs.unsized.includes(q)))
      return false;
    return bounds.every(([, path]) =>
      theirs.bounds.some(
        ([name, other]) => name === q && sameTrait(path!, other!),
      ),
    );
  });
}

function predicatesOf(
  impl: GraphSymbol,
): { bounds: string[][]; unsized: string[] } | undefined {
  const bounds = data(impl).implBounds,
    unsized = data(impl).implUnsized;
  return Array.isArray(bounds) && Array.isArray(unsized)
    ? { bounds: bounds as string[][], unsized: unsized as string[] }
    : undefined;
}
