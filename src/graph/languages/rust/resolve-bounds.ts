// SPDX-License-Identifier: MIT
/** Methods of a type parameter's bound traits. */
import type { GraphSymbol } from "../../types.js";
import { compact, data, str, unique } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { itemPresence } from "./resolve-lazy.js";
import { scopedMembers } from "./resolve-members.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data, Found, Place } from "./resolve-types.js";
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
