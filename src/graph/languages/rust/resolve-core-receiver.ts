// SPDX-License-Identifier: MIT
/** Core and standard library methods on receivers the checkout cannot type. */
import type { GraphLink, LibraryTarget } from "../../types.js";
import {
  compilerFloor,
  coreMethod,
  coreMethodName,
  primitiveReceiver,
  stdSplitOwner,
  tableMinor,
} from "./core-methods.js";
import { base, compact, data, str } from "./resolve-common.js";
import { corePreludeUnavailable, find } from "./resolve-find.js";
import { libraryOpaque, qualified, sitePlaces } from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import { libraryAt } from "./resolve-library.js";
import { parentScope } from "./resolve-methods.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data, Found, Place, Typed } from "./resolve-types.js";
import {
  declarationPlace,
  isGap,
  splitReference,
} from "./resolve-typing-steps.js";
import { traitRisk } from "./resolve-trait-risk.js";
import { typing } from "./resolve-typing.js";

export function clearReceiverScope(
  st: RustResolver,
  loc: Place,
  scope: string,
): boolean {
  for (;;) {
    if (libraryOpaque(st, `${loc.crate.root}|${qualified(st, loc, scope)}`))
      return false;
    if (!scope || scope === loc.local) return true;
    scope = parentScope(st, scope);
  }
}

/** Resolve a written receiver type, keeping its declaration's scope. */
export function coreReceiver(
  st: RustResolver,
  l: GraphLink,
  t: Typed,
  followAlias = true,
): { owner: string; borrow: string } | undefined {
  const ref = splitReference(st, t.text);
  if (
    !ref ||
    (ref.borrow !== "owned" && t.borrow !== "owned") ||
    t.future ||
    t.loc.uncertain ||
    t.loc.directoryUnverified ||
    corePreludeUnavailable(st, t.loc) ||
    !clearReceiverScope(st, t.loc, t.scope)
  )
    return;
  const borrow = ref.borrow === "owned" ? t.borrow : ref.borrow;
  // The written brackets prove slice identity for a simple element type.
  // Arrays and additional references need separate method lookup evidence.
  if (
    borrow !== "owned" &&
    /^\[(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*\]$/u.test(
      compact(ref.text),
    )
  )
    return { owner: "slice::[T]", borrow };
  const owner = base(compact(ref.text));
  if (
    !/^(?:::)?[_\p{ID_Start}][\p{ID_Continue}]*(?:::[_\p{ID_Start}][\p{ID_Continue}]*)*$/u.test(
      owner,
    ) ||
    t.generics.split(",").includes(owner.split("::")[0]!)
  )
    return;
  let binding: Found;
  st.libraryLookup = true;
  try {
    binding = find(st, owner, t.loc, t.scope, "type");
  } finally {
    st.libraryLookup = false;
  }
  if (!binding.complete || binding.failedFiles?.length) return;
  if (
    primitiveReceiver(owner) &&
    owner === compact(ref.text) &&
    !binding.bound &&
    !binding.library &&
    !binding.symbols.length &&
    !binding.possibleImportNames?.length
  )
    return { owner, borrow };

  if (
    followAlias &&
    binding.symbols.length === 1 &&
    binding.symbols[0]!.kind === "type"
  ) {
    const alias = binding.symbols[0]!;
    const d = data(alias);
    const place = declarationPlace(st, alias);
    const generics = (d.generics ?? []) as string[];
    // No substitution is needed when the outer constructor is written in
    // the alias and independent of its type parameters.
    if (
      place &&
      !itemPresence(st, alias).length &&
      !(d.conditions as string[] | undefined)?.length &&
      d.bounded !== true
    )
      return coreReceiver(
        st,
        l,
        {
          ...t,
          text: str(d.aliasType),
          loc: place,
          scope: str(d.scope),
          generics: generics.map((g) => g.split("=")[0]!.trim()).join(","),
          borrow,
        },
        false,
      );
  }
  if (
    binding.symbols.length ||
    (!binding.library && owner !== "Option" && owner !== "Result")
  )
    return;
  const target = libraryAt(
    st,
    { ...l, kind: "types", targetName: owner },
    {},
    t.loc,
    t.scope,
  );
  return target?.ecosystem === "rust-std" &&
    ["std", "core"].includes(target.unit) &&
    ["option::Option", "result::Result"].includes(target.symbol ?? "")
    ? { owner: target.symbol!, borrow }
    : undefined;
}

export function coreMethodFor(
  st: RustResolver,
  l: GraphLink,
  d: Data,
): LibraryTarget | "core-method-owner-version-unverified" | undefined {
  const name = str(d.method);
  const literal = str(d.receiverLiteralType);
  const written = str(d.receiverType);
  const arity = Number(d.argumentCount);
  if (
    !coreMethodName(name) ||
    (!literal && !written && !d.receiverExpr) ||
    d.receiverStructLiteral ||
    d.namespaceUnknown ||
    d.conditionalBinding ||
    d.macroArguments ||
    itemPresence(st, l).length ||
    Number(d.argumentMinimum ?? arity) !== arity
  )
    return;
  const scope = str(d.scope);
  const targets = sitePlaces(
    st,
    l.file,
    scope,
    (d.conditions ?? []) as string[],
  ).map((place) => {
    const conditions = [
      ...(place.conditions ?? []),
      ...((d.conditions ?? []) as string[]),
    ];
    const loc = { ...place, conditions };
    const edition = loc.crate.edition;
    if (
      !edition ||
      loc.uncertain ||
      loc.directoryUnverified ||
      conditions.some((c) => c.includes("?")) ||
      corePreludeUnavailable(st, loc) ||
      !clearReceiverScope(st, loc, scope)
    )
      return;
    const typed = literal
      ? undefined
      : written
        ? {
            text: written,
            loc,
            scope: str(d.typeScope),
            generics: str(d.genericBindings),
            borrow: str(d.receiverBorrow),
            mutable: d.receiverMutable === true,
            syntax: str(d.receiverArgumentSyntax),
          }
        : typing(st, d.receiverExpr as Data, loc, { file: l.file, scope });
    const receiver = literal
      ? {
          owner: literal === "&str" ? "str" : literal,
          borrow: literal === "&str" ? "shared" : "owned",
        }
      : typed && !isGap(st, typed)
        ? coreReceiver(st, l, typed)
        : undefined;
    // At the first probe, an applicable inherent method wins over traits.
    // A borrow, reborrow, or deref to another receiver form needs its own
    // proof of what Rust would find at the earlier steps.
    if (!receiver) return;
    const method = coreMethod(
      receiver.owner,
      name,
      receiver.borrow as "owned" | "shared" | "mutable",
      arity,
    );
    if (!method) return;
    const floor = compilerFloor(edition, loc.crate.rustVersionMinor);
    const noStd = mayBeNoStd(st, loc);
    // Without std, a method alloc or std declares is not the crate's to call.
    if (noStd && method.unit !== "core") return;
    return {
      symbol: method.symbol,
      unit: method.unit,
      available:
        floor >= method.since &&
        (!noStd ||
          floor >= tableMinor() ||
          !stdSplitOwner(receiver.owner) ||
          !competingTraitMethod(st, name, loc, scope)),
    };
  });
  const first = targets[0];
  if (
    first &&
    targets.every((t) => t?.symbol === first.symbol && t.unit === first.unit)
  ) {
    if (targets.some((t) => !t?.available))
      return "core-method-owner-version-unverified";
    return {
      ecosystem: "rust-std",
      unit: first.unit,
      symbol: first.symbol,
      evidence: "declaring-owner",
    };
  }
}

function mayBeNoStd(st: RustResolver, loc: Place): boolean {
  const root = data(st.units.get(loc.crate.root) ?? {});
  return ((root.noStdConditions ?? []) as string[][]).some((cs) =>
    possible(st, [...(loc.conditions ?? []), ...cs]),
  );
}

/**
 * Whether a trait in scope could supply a method of this name. The table
 * records where a method is declared in the pinned release, not when it
 * reached core. Only a type std itself extends (the floats, whose maths
 * needs the platform) has had methods move into core; before such a move a
 * `no_std` crate's call found the trait's method.
 */
function competingTraitMethod(
  st: RustResolver,
  name: string,
  loc: Place,
  scope: string,
): boolean {
  if (st.extensionNames.has(name)) return true;
  const risk = traitRisk(st, scope, loc);
  return risk.other || risk.glob || risk.standard.size > 0;
}
