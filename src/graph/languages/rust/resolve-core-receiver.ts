// SPDX-License-Identifier: MIT
/** Core and standard library methods on receivers the checkout cannot type. */
import type { GraphLink, GraphSymbol, LibraryTarget } from "../../types.js";
import { coreMethodName, primitiveReceiver } from "./core-methods.js";
import { preludePath } from "./library-std.js";
import { splitArguments } from "./resolve-arguments.js";
import {
  base,
  compact,
  data,
  str,
  withoutLifetimes,
} from "./resolve-common.js";
import { corePreludeUnavailable, find } from "./resolve-find.js";
import { libraryOpaque, qualified, sitePlaces } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { argumentsProven, libraryAt } from "./resolve-library.js";
import { sourceAliasStd } from "./library-registry.js";
import { parentScope } from "./resolve-methods.js";
import type { RustResolver } from "./resolve-state.js";
import { checkoutTraitAt } from "./resolve-std-checkout.js";
import { stdMethodAt } from "./resolve-std-probe.js";
import { parseStdText, stdText } from "./resolve-std-types.js";
import type { Data, Found, Place, Typed } from "./resolve-types.js";
import {
  declarationPlace,
  isGap,
  splitReference,
} from "./resolve-typing-steps.js";
import { typing } from "./resolve-typing.js";
import { rustStdTable, stdPathItems } from "./std-table.js";

/**
 * A receiver of a std type: the table key (`core::option::Option`, `str`,
 * `slice`), its written arguments, how it is held, and its text as `Self`.
 */
export type StdReceiver = {
  key: string;
  args: string[];
  borrow: string;
  self: string;
};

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
  t: Typed,
  followAlias = true,
): StdReceiver | undefined {
  const ref = splitReference(st, t.text);
  if (
    !ref ||
    (ref.borrow !== "owned" && t.borrow !== "owned") ||
    t.future ||
    t.loc.uncertain ||
    t.loc.directoryUnverified ||
    corePreludeUnavailable(st, t.loc)
  )
    return;
  // The written name needs no macro-free scope: each lookup below withholds
  // where a macro could shadow it (a primitive, a prelude or library name),
  // and an explicit import or a declared alias wins over macro output.
  const borrow = ref.borrow === "owned" ? t.borrow : ref.borrow;
  const written = compact(ref.text);
  const std = parseStdText(st, written);
  if (std) return { ...std, borrow, self: stdText(std.key, std.args) };
  // The written brackets prove slice identity for a simple element type.
  // Arrays and additional references need separate method lookup evidence.
  if (
    borrow !== "owned" &&
    /^\[(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*\]$/u.test(
      written,
    )
  )
    return {
      key: "slice",
      args: [written.slice(1, -1)],
      borrow,
      self: written,
    };
  const owner = base(written);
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
    owner === written &&
    !binding.bound &&
    !binding.library &&
    !binding.symbols.length &&
    !binding.possibleImportNames?.length
  )
    return { key: owner, args: [], borrow, self: owner };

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
    (!binding.library &&
      (owner.includes("::") ||
        !preludePath(owner, t.loc.crate.edition, "type")))
  )
    return;
  // A dependency's alias of a standard type, read from its source.
  const lib = binding.library;
  if (lib?.unit.ecosystem === "cargo") {
    const alias =
      followAlias && lib.source && lib.parts.length
        ? sourceAliasStd(lib.source, lib.parts)
        : undefined;
    const items = alias ? stdPathItems(alias.unit, alias.parts.join("::")) : [];
    if (items.length !== 1 || !["s", "S", "e", "u"].includes(items[0]!.kind))
      return;
    const target = withoutLifetimes(alias!.text);
    const args =
      (target.includes("<")
        ? splitArguments(st, target.slice(target.indexOf("<")))
        : []) ?? [];
    const key = items[0]!.key;
    return { key, args, borrow, self: stdText(key, args) };
  }
  const target = libraryAt(
    st,
    { kind: "types", targetName: owner, file: t.loc.file } as GraphLink,
    {},
    t.loc,
    t.scope,
  );
  if (target?.ecosystem !== "rust-std" || !target.symbol) return;
  const items = stdPathItems(target.unit, target.symbol);
  const kind = items.length === 1 ? items[0]!.kind : undefined;
  if (!kind || !["s", "S", "e", "u", "a"].includes(kind)) return;
  // Arguments only fill in results; lifetimes would read as quotes here,
  // and arguments that cannot be split stay unknown.
  const plain = withoutLifetimes(written);
  const args =
    (plain.includes("<")
      ? splitArguments(st, plain.slice(plain.indexOf("<")))
      : []) ?? [];
  const key = items[0]!.key;
  if (kind !== "a") return { key, args, borrow, self: stdText(key, args) };
  // A std type alias (`io::Result<T>`): the type it names, from the table.
  if (!followAlias) return;
  const named = parseStdText(st, stdText(key, args));
  const type = named && rustStdTable().types.get(named.key);
  if (!named || !type || !["s", "e", "u"].includes(type.kind)) return;
  return { ...named, borrow, self: stdText(named.key, named.args) };
}

export function coreMethodFor(
  st: RustResolver,
  l: GraphLink,
  d: Data,
):
  | LibraryTarget
  | GraphSymbol
  | "core-method-owner-version-unverified"
  | undefined {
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
      !clearReceiverScope(st, loc, scope) ||
      (d.macroArguments && !argumentsProven(st, l, d, loc))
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
      ? literal === "&str"
        ? { key: "str", args: [], borrow: "shared", self: "str" }
        : { key: literal, args: [], borrow: "owned", self: literal }
      : typed && !isGap(st, typed)
        ? coreReceiver(st, typed)
        : undefined;
    // At the first probe, an applicable inherent method wins over traits;
    // the autoref step needs proof that no trait method comes first.
    const site = { file: l.file, scope };
    if (!receiver)
      return typed && !isGap(st, typed)
        ? checkoutTraitAt(st, typed, name, arity, loc, site)
        : undefined;
    return stdMethodAt(st, receiver, name, arity, loc, site);
  });
  const first = targets[0];
  if (
    first &&
    targets.every((t) => t?.symbol === first.symbol && t.unit === first.unit)
  ) {
    if (targets.some((t) => !t?.available))
      return "core-method-owner-version-unverified";
    if (first.own && targets.every((t) => t?.own === first.own))
      return first.own;
    return {
      ecosystem: "rust-std",
      unit: first.unit,
      symbol: first.symbol,
      evidence: "declaring-owner",
    };
  }
}
