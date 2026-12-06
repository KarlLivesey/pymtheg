// SPDX-License-Identifier: MIT
/**
 * Inherent methods of a dependency's types: `file.path()` with a receiver
 * of type `tempfile::NamedTempFile`. The method is read from the type's own
 * crate source: one public method of the name in an impl block written for
 * every instance of the type. A bounded impl (`impl<R: Read> Decoder<R>`)
 * counts when each bound is one the caller declares on the type parameter
 * written in its place (`fn f<P: Read>(d: Decoder<P>)`): the impl's
 * predicates then hold, so the candidate is not dropped. rustc's probe reaches
 * it before any trait method when it takes `self` the way the value is held,
 * or at the autoref step when no trait in scope comes first
 * (`inherentReached`). Anything else is withheld.
 */
import type { GraphLink, LibraryTarget } from "../../types.js";
import type { LibraryPath } from "./library.js";
import {
  sourceInherentMethod,
  sourceTraitIdentity,
  type InherentMethod,
  type SourceRef,
} from "./library-registry.js";
import { splitArguments } from "./resolve-arguments.js";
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
      typed &&
      inherentTarget(
        st,
        typed,
        name,
        loc,
        { file: l.file, scope },
        str(d.receiverType)
          ? (d.receiverArgumentBounds as ArgumentBounds | undefined)
          : undefined,
      )
    );
  });
  const first = targets[0];
  return first &&
    targets.every((t) => t?.unit === first.unit && t.symbol === first.symbol)
    ? first
    : undefined;
}

/** Parse-time bounds of a receiver type's parameter arguments, by name. */
type ArgumentBounds = Record<string, { bounds: string[][]; unsized: boolean }>;

function inherentTarget(
  st: RustResolver,
  typed: Typed,
  name: string,
  loc: Place,
  site: { file: string; scope: string },
  argumentBounds: ArgumentBounds | undefined,
): LibraryTarget | undefined {
  const selected = dependencyInherentMethod(
    st,
    typed,
    name,
    loc,
    site,
    argumentBounds,
  );
  return (
    selected && {
      ...selected.lib.unit,
      symbol: [...selected.lib.parts, name].join("::"),
      evidence: "declaring-owner",
    }
  );
}

/**
 * The dependency type's inherent method a call on `typed` reaches, with
 * the type's library path and the receiver's own written type (`Self`).
 */
export function dependencyInherentMethod(
  st: RustResolver,
  typed: Typed,
  name: string,
  loc: Place,
  site: { file: string; scope: string },
  argumentBounds: ArgumentBounds | undefined,
):
  | {
      lib: LibraryPath & { source: SourceRef };
      method: InherentMethod;
      self: string;
    }
  | undefined {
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
  const method = sourceInherentMethod(lib.source, lib.parts, name);
  if (
    !method ||
    (method.proof &&
      !predicatesHold(
        st,
        method.proof,
        lib.source,
        ref.text,
        typed,
        argumentBounds,
      )) ||
    !inherentReached(st, name, method.form, borrow, undefined, loc, site)
  )
    return undefined;
  return {
    lib: { ...lib, source: lib.source },
    method,
    self: compact(ref.text),
  };
}

/**
 * A bounded impl's predicates hold for the receiver's arguments: each bound
 * on an impl parameter names the same dependency trait as a bound the site
 * declares on the type parameter written in its place, and a parameter the
 * impl keeps `Sized` is not relaxed by `?Sized` there.
 */
function predicatesHold(
  st: RustResolver,
  proof: NonNullable<InherentMethod["proof"]>,
  source: SourceRef,
  receiver: string,
  typed: Typed,
  argumentBounds: ArgumentBounds | undefined,
): boolean {
  const text = compact(receiver);
  const open = text.indexOf("<");
  const args = open < 0 ? [] : splitArguments(st, text.slice(open));
  if (!args || !argumentBounds || args.length !== proof.args.length)
    return false;
  const at = (p: string) => compact(args[proof.args.indexOf(p)] ?? "");
  const siteTrait = (path: string, scope: string): string | undefined => {
    if (find(st, path, typed.loc, scope, "type").symbols.length) return;
    const previous = st.libraryLookup;
    st.libraryLookup = true;
    try {
      const f = find(st, path, typed.loc, scope, "type");
      const lib = f.library;
      return f.complete &&
        !f.failedFiles?.length &&
        lib?.unit.ecosystem === "cargo" &&
        lib.source &&
        lib.parts.length
        ? sourceTraitIdentity(lib.source, { parts: lib.parts })
        : undefined;
    } finally {
      st.libraryLookup = previous;
    }
  };
  for (const [p, path] of proof.bounds) {
    const declared = argumentBounds[at(p!)];
    const wanted = sourceTraitIdentity(source, {
      at: proof.place,
      written: path!,
    });
    if (
      !declared ||
      !wanted ||
      !declared.bounds.some(([b, scope]) => siteTrait(b!, scope!) === wanted)
    )
      return false;
  }
  return proof.args.every(
    (p) =>
      p.startsWith("'") ||
      proof.unsized.includes(p) ||
      (argumentBounds[at(p)]
        ? !argumentBounds[at(p)]!.unsized
        : !/^(?:str|\[|dyn\b)/.test(at(p))),
  );
}
