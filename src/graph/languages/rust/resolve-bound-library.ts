// SPDX-License-Identifier: MIT
/**
 * A method call on a value whose type is a type parameter bounded by std or
 * dependency traits: `s.into()` with `S: Into<String>`, `t.clone()` with
 * `T: Clone`. The parameter's bounds are its own candidates and come before
 * any trait merely in scope at the same probe step (Reference, "Method call
 * expressions"; confirmed with rustc 1.98), like a `dyn` object's traits.
 * Checkout bound traits are `boundMethod`'s (resolve-bounds.ts).
 */
import type { GraphLink, LibraryTarget } from "../../types.js";
import { compact, str } from "./resolve-common.js";
import { sitePlaces } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import type { RustResolver } from "./resolve-state.js";
import { libraryBoundsTarget } from "./resolve-trait-objects.js";
import type { Data } from "./resolve-types.js";

export function boundLibraryMethod(
  st: RustResolver,
  l: GraphLink,
  d: Data,
): LibraryTarget | undefined {
  const bounds = (d.receiverBounds ?? []) as string[][];
  const borrow = str(d.receiverBorrow);
  if (
    !d.method ||
    !bounds.length ||
    !["owned", "shared", "mutable"].includes(borrow) ||
    d.namespaceUnknown ||
    d.conditionalBinding ||
    d.macroArguments ||
    itemPresence(st, l).length
  )
    return undefined;
  const name = compact(str(d.method));
  const written = (d.conditions ?? []) as string[];
  if (written.some((c) => c.includes("?"))) return undefined;
  const targets = sitePlaces(st, l.file, str(d.scope), written).map((place) => {
    const loc = {
      ...place,
      conditions: [...(place.conditions ?? []), ...written],
    };
    if (loc.uncertain || loc.directoryUnverified) return undefined;
    return libraryBoundsTarget(
      st,
      bounds.map(([path, scope]) => ({ path: path!, scope: scope! })),
      { borrow, loc, site: { file: l.file, scope: str(d.scope) } },
      "",
      name,
    );
  });
  const first = targets[0];
  return first &&
    targets.every((t) => t?.unit === first.unit && t.symbol === first.symbol)
    ? first
    : undefined;
}
