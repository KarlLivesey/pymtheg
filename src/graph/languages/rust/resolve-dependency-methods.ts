// SPDX-License-Identifier: MIT
/**
 * Inherent methods of a dependency's types: `file.path()` with a receiver
 * of type `tempfile::NamedTempFile`. The method is read from the type's own
 * crate source: one public method of the name in an impl block written for
 * every instance of the type, with no bounds to prove. rustc's probe reaches
 * it before any trait method when it takes `self` the way the value is held,
 * or at the autoref step when no trait in scope comes first
 * (`inherentReached`). Anything else is withheld.
 */
import type { GraphLink, LibraryTarget } from "../../types.js";
import { sourceInherentMethod } from "./library-registry.js";
import { compact, str } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { sitePlaces } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { argumentsProven } from "./resolve-library.js";
import type { RustResolver } from "./resolve-state.js";
import { inherentReached } from "./resolve-std-probe.js";
import type { Data, Found, Place, Typed } from "./resolve-types.js";
import { isGap, splitReference } from "./resolve-typing-steps.js";
import { typing } from "./resolve-typing.js";

const PLAIN_PATH =
  /^(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*$/u;

export function dependencyMethodFor(
  st: RustResolver,
  l: GraphLink,
  d: Data,
): LibraryTarget | undefined {
  if (
    !d.method ||
    d.namespaceUnknown ||
    d.conditionalBinding ||
    d.receiverStructLiteral ||
    itemPresence(st, l).length
  )
    return undefined;
  const name = compact(str(d.method));
  const scope = str(d.scope);
  const written = (d.conditions ?? []) as string[];
  if (written.some((c) => c.includes("?"))) return undefined;
  const targets = sitePlaces(st, l.file, scope, written).map((place) => {
    const loc = {
      ...place,
      conditions: [...(place.conditions ?? []), ...written],
    };
    if (
      loc.uncertain ||
      loc.directoryUnverified ||
      (d.macroArguments && !argumentsProven(st, l, d, loc))
    )
      return undefined;
    let typed: Typed | undefined;
    if (str(d.receiverType))
      typed = {
        text: str(d.receiverType),
        loc,
        scope: str(d.typeScope),
        generics: str(d.genericBindings),
        borrow: str(d.receiverBorrow),
        mutable: d.receiverMutable === true,
        syntax: str(d.receiverArgumentSyntax),
      };
    else if (d.receiverExpr) {
      const t = typing(st, d.receiverExpr as Data, loc, {
        file: l.file,
        scope,
      });
      if (!isGap(st, t) && !t.future) typed = t;
    }
    return (
      typed && inherentTarget(st, typed, name, loc, { file: l.file, scope })
    );
  });
  const first = targets[0];
  return first &&
    targets.every((t) => t?.unit === first.unit && t.symbol === first.symbol)
    ? first
    : undefined;
}

function inherentTarget(
  st: RustResolver,
  typed: Typed,
  name: string,
  loc: Place,
  site: { file: string; scope: string },
): LibraryTarget | undefined {
  const ref = splitReference(st, typed.text);
  if (!ref || (ref.borrow !== "owned" && typed.borrow !== "owned"))
    return undefined;
  const borrow = ref.borrow === "owned" ? typed.borrow : ref.borrow;
  const path = compact(ref.text).replace(/<[\s\S]*>$/, "");
  const head = path.replace(/^::/, "").split("::")[0]!;
  if (
    !PLAIN_PATH.test(path) ||
    head === "Self" ||
    typed.generics.split(",").includes(head)
  )
    return undefined;
  // A checkout type, or one the lookup cannot settle, is not a dependency's.
  if (find(st, path, typed.loc, typed.scope, "type").symbols.length)
    return undefined;
  const previous = st.libraryLookup;
  st.libraryLookup = true;
  let f: Found;
  try {
    f = find(st, path, typed.loc, typed.scope, "type");
  } finally {
    st.libraryLookup = previous;
  }
  const lib = f.library;
  if (
    !f.complete ||
    f.symbols.length ||
    f.failedFiles?.length ||
    !lib?.parts.length ||
    lib.unit.ecosystem !== "cargo" ||
    !lib.source
  )
    return undefined;
  const form = sourceInherentMethod(lib.source, lib.parts, name);
  if (!form || !inherentReached(st, name, form, borrow, undefined, loc, site))
    return undefined;
  return {
    ...lib.unit,
    symbol: [...lib.parts, name].join("::"),
    evidence: "declaring-owner",
  };
}
