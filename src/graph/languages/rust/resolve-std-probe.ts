// SPDX-License-Identifier: MIT
/**
 * The method probe on a standard library receiver, read from the generated
 * table, and the types such calls return. Follows the reference's probe
 * order ("Method call expressions"): at the receiver's own type an inherent
 * method wins over trait methods; an owned receiver reaches a `&self` or
 * `&mut self` inherent method only at the autoref step, after every trait
 * method in scope that takes the receiver by value.
 */
import type { GraphLink, GraphSymbol } from "../../types.js";
import {
  compilerFloor,
  methodSince,
  methodSymbol,
  stdSplitOwner,
  tableMinor,
  inherentMethod,
} from "./core-methods.js";
import {
  preludeTraitKeys,
  standardHome,
  standardTraitsNamed,
} from "./library-std.js";
import { data } from "./resolve-common.js";
import { coreReceiver, type StdReceiver } from "./resolve-core-receiver.js";
import { checkoutTraitAt } from "./resolve-std-checkout.js";
import { possible } from "./resolve-lazy.js";
import { libraryAt, withoutTurbofish } from "./resolve-library.js";
import { blanketMethods, referenceMethodNames } from "./std-trait-methods.js";
import { scopedMembers, unknownMethods } from "./resolve-members.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import type { RustResolver } from "./resolve-state.js";
import {
  instantiate,
  parameterNames,
  parseStdText,
  protect,
  stdResult,
  stdText,
} from "./resolve-std-types.js";
import {
  mayBeCandidate,
  ownCheckoutSelf,
  traitRisk,
} from "./resolve-trait-risk.js";
import type { Place, Typed, Typing } from "./resolve-types.js";
import {
  rustStdTable,
  stableBy,
  type StdMethod,
  stdFunction,
  stdMayImplement,
  stdMethods,
  stdMethodUncertain,
  stdPathItems,
  stdTraitItems,
  type StdTraitItem,
} from "./std-table.js";

export type StdSelection = {
  symbol: string;
  unit: string;
  /** False when the compiler floor cannot prove the method is the one called. */
  available: boolean;
  /** The declared result, its parameters' values and `Self`. */
  returns: string;
  params: Map<string, string>;
  self: string;
  /** The selected item's parameter types (not `self`) and its generics. */
  inputs: readonly string[];
  generics: string;
  /** The project's own method, where the receiver's type has one. */
  own?: GraphSymbol | undefined;
};

export type Site = { file: string; scope: string };
const derefTrait = "core::ops::deref::Deref";

/**
 * The method a call on a std receiver selects, if provable: an inherent
 * method of the receiver's type (first step or autoref), else, when the
 * type declares nothing of the name, an inherent method of a deref target
 * or the one trait method of the name in scope.
 */
export function stdMethodAt(
  st: RustResolver,
  receiver: StdReceiver,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
): StdSelection | undefined {
  const edition = loc.crate.edition;
  if (!edition) return;
  const own = inherentAt(st, receiver, name, arity, loc, site);
  if (own !== "none") return own;
  return (
    derefAt(st, receiver, name, arity, loc, site, 0) ??
    traitAt(st, receiver, name, arity, loc, site)
  );
}

/** "none" when the receiver's type declares no inherent item of the name. */
function inherentAt(
  st: RustResolver,
  receiver: StdReceiver,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
): StdSelection | undefined | "none" {
  if (!stdMethods(receiver.key, name).length)
    return stdMethodUncertain(receiver.key, name) ? undefined : "none";
  const found = inherentMethod(receiver.key, name, arity);
  if (!found) return;
  const { method, params, bounded } = found;
  const reached =
    (!bounded || soleCandidate(st, name, receiver.key, loc, site)) &&
    inherentReached(
      st,
      name,
      method.receiver,
      receiver.borrow,
      receiver.key,
      loc,
      site,
    );
  if (!reached) return;
  return selection(st, receiver.key, receiver, method, params, loc, site);
}

/**
 * The probe reaches an inherent method taking `self` as `form` on a
 * receiver held as `borrow` before any trait method of the name: at the
 * first step, or at the autoref step when no trait in scope comes first.
 * `key` is the receiver's std table key; without one, the type may
 * implement any trait.
 */
export function inherentReached(
  st: RustResolver,
  name: string,
  form: string,
  borrow: string,
  key: string | undefined,
  loc: Place,
  site: Site,
): boolean {
  return (
    form === borrow ||
    (borrow === "owned" &&
      (form === "shared" || form === "mutable") &&
      autorefClear(st, name, form, key, loc, site)) ||
    (borrow === "mutable" &&
      form === "shared" &&
      !referenceMethodNames().has(name) &&
      autorefClear(st, name, "mutable", key, loc, site))
  );
}

function selection(
  st: RustResolver,
  key: string,
  receiver: StdReceiver,
  method: StdMethod,
  params: readonly string[],
  loc: Place,
  site: Site,
): StdSelection | undefined {
  const floor = compilerFloor(loc.crate.edition!, loc.crate.rustVersionMinor);
  const noStd = mayBeNoStd(st, loc);
  // Without std, a method alloc or std declares is not the crate's to call.
  if (noStd && method.unit !== "core") return;
  return {
    symbol: methodSymbol(key, method),
    unit: method.unit,
    available:
      floor >= methodSince(key, method) &&
      (!noStd ||
        floor >= tableMinor() ||
        !stdSplitOwner(key) ||
        !competingTraitMethod(st, method.name, loc, site.scope)),
    returns: method.returns,
    params: new Map(params.map((p, i) => [p, receiver.args[i] ?? "_"])),
    self: receiver.self,
    inputs: method.params,
    generics: method.generics,
  };
}

/**
 * The target of the receiver type's one `Deref` impl, when it covers every
 * instance and is a std type, `str` or a slice.
 */
function derefTarget(
  st: RustResolver,
  receiver: StdReceiver,
): StdReceiver | undefined {
  const impls = (rustStdTable().impls.get(receiver.key) ?? []).filter(
    (i) => i.trait.replace(/<.*$/, "") === derefTrait,
  );
  const impl = impls[0];
  const binding = impl?.bindings
    .split("; ")
    .find((b) => b.startsWith("Target="));
  if (impls.length !== 1 || !impl?.universal || !binding) return;
  if (rustStdTable().uncertain.has(`I|${receiver.key}|${derefTrait}`)) return;
  const text = instantiate(
    binding.slice("Target=".length),
    new Map(impl.universal.map((p, i) => [p, receiver.args[i] ?? "_"])),
    receiver.self,
  );
  const borrow = receiver.borrow === "shared" ? "shared" : "owned";
  if (text === "str") return { key: "str", args: [], borrow, self: text };
  if (/^\[[^;]*\]$/.test(text))
    return { key: "slice", args: [text.slice(1, -1)], borrow, self: text };
  const std = parseStdText(st, text);
  return std ? { ...std, borrow, self: text } : undefined;
}

/**
 * A `&self` or `&mut self` inherent method of a deref target, reached after
 * every step of the receiver's own type. With no trait in scope having an
 * item of the name and the receiver's type declaring none, nothing comes
 * first; a `&mut self` method needs a receiver not behind `&`.
 */
function derefAt(
  st: RustResolver,
  receiver: StdReceiver,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
  depth: number,
): StdSelection | undefined {
  const target = depth < 3 ? derefTarget(st, receiver) : undefined;
  if (
    !target ||
    referenceMethodNames().has(name) ||
    !autorefClear(st, name, "mutable", receiver.key, loc, site)
  )
    return;
  if (!stdMethods(target.key, name).length)
    return stdMethodUncertain(target.key, name)
      ? undefined
      : derefAt(st, target, name, arity, loc, site, depth + 1);
  const found = inherentMethod(target.key, name, arity);
  if (
    !found ||
    (found.bounded && stdMayImplement(target.key, derefTrait)) ||
    !(
      found.method.receiver === "shared" ||
      (found.method.receiver === "mutable" && target.borrow === "owned")
    )
  )
    return;
  return selection(
    st,
    target.key,
    target,
    found.method,
    found.params,
    loc,
    site,
  );
}

/**
 * The one trait method of the name in scope, when no inherent method of the
 * name exists on the receiver's type or its deref targets: whatever step
 * finds it, every candidate is that trait's item.
 */
function traitAt(
  st: RustResolver,
  receiver: StdReceiver,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
): StdSelection | undefined {
  // Every deref target must be a std type declaring nothing of the name:
  // a target the table cannot spell (`Box<Foo>` to `Foo`) has its own.
  for (let t = receiver, depth = 0; ; depth++) {
    if (!stdMayImplement(t.key, derefTrait)) break;
    const next = depth < 3 ? derefTarget(st, t) : undefined;
    if (
      !next ||
      stdMethods(next.key, name).length ||
      stdMethodUncertain(next.key, name)
    )
      return;
    t = next;
  }
  const sole = soleStdTraitItem(st, name, arity, loc, site, true);
  if (!sole) return;
  return {
    ...sole,
    // A by-value item called through a reference may have the reference
    // as `Self` (`impl IntoIterator for &Vec<T>`); its result is unknown.
    returns:
      sole.item.receiver === "owned" && receiver.borrow !== "owned"
        ? "?"
        : projected(sole.item.returns, receiver),
    params: new Map(),
    self: receiver.self,
    inputs: sole.item.params,
    generics: sole.item.generics,
  };
}

/**
 * The one std trait in scope with a method of the name, when no other trait
 * source could supply one: whatever probe step finds a candidate, it is
 * this trait's item, so a call with no inherent method of the name selects
 * it. Its target is the trait method; implementations are separate.
 */
export function soleStdTraitItem(
  st: RustResolver,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
  /** The receiver has a std type: a checkout type's own impls cannot apply. */
  stdReceiver = false,
):
  | { item: StdTraitItem; symbol: string; unit: string; available: boolean }
  | undefined {
  const traits = scopeTraits(st, name, loc, site, stdReceiver);
  if (!traits) return;
  const candidates = [...traits].filter((trait) =>
    stdTraitItems(trait, name).some(
      (i) => i.receiver !== "type" && i.receiver !== "none",
    ),
  );
  const trait = candidates[0];
  const item = trait && stdTraitItems(trait, name)[0];
  if (
    candidates.length !== 1 ||
    !trait ||
    !item ||
    stdTraitItems(trait, name).length !== 1 ||
    item.arity !== arity
  )
    return;
  const unit = trait.slice(0, trait.indexOf("::"));
  const floor = compilerFloor(loc.crate.edition!, loc.crate.rustVersionMinor);
  if (mayBeNoStd(st, loc) && unit !== "core") return;
  return {
    item,
    symbol: `${standardHome(unit, trait) ?? trait}::${name}`,
    unit,
    available: stableBy(item.since, floor),
  };
}

/**
 * `<Self as Trait>::Name` in a trait item's result, from the receiver type's
 * one impl of that trait covering every instance.
 */
function projected(returns: string, receiver: StdReceiver): string {
  return returns.replace(
    /<Self as ((?:core|alloc|std)(?:::\w+)+)(?:<[^<>]*>)?>::(\w+)/g,
    (whole, trait: string, assoc: string) => {
      const impls = (rustStdTable().impls.get(receiver.key) ?? []).filter(
        (i) => i.trait.replace(/<.*$/, "") === trait,
      );
      const binding = impls[0]?.bindings
        .split("; ")
        .find((b) => b.startsWith(`${assoc}=`));
      if (impls.length !== 1 || !impls[0]!.universal || !binding) return whole;
      return protect(
        instantiate(
          binding.slice(assoc.length + 1),
          new Map(
            impls[0]!.universal.map((p, i) => [p, receiver.args[i] ?? "_"]),
          ),
          receiver.self,
        ),
      );
    },
  );
}

export function mayBeNoStd(st: RustResolver, loc: Place): boolean {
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
  return (
    risk.other || risk.glob || risk.standard.size > 0 || risk.names.has(name)
  );
}

/**
 * The std traits in scope at a site (the edition's preludes and the scope's
 * std imports), or undefined when another trait source could supply a
 * method of the name: a checkout trait, an unread file, an import the
 * module cannot place, or a std glob.
 */
function scopeTraits(
  st: RustResolver,
  name: string,
  loc: Place,
  site: Site,
  stdReceiver = false,
): Set<string> | undefined {
  if (relevantFailures(st, loc.crate.root).length) return;
  if (loc.file !== site.file || !loc.crate.edition) return;
  const risk = traitRisk(st, site.scope, loc);
  if (risk.other || risk.standardGlob || risk.names.has(name)) return;
  if (
    unknownMethods(st, loc.crate.root, name).some(
      (m) =>
        mayBeCandidate(st, m, risk) &&
        // An impl for a checkout type adds methods to that type only.
        !(stdReceiver && ownCheckoutSelf(st, m)),
    )
  )
    return;
  // A checkout trait offers its methods only where it is in scope: declared
  // in a scope the call sees, or imported there (Reference, "Method call
  // expressions"). Elsewhere a method of the name cannot be a candidate.
  for (const t of risk.checkoutTraits)
    if (scopedMembers(st, t).some((m) => m.name === name)) return;
  const traits = new Set(preludeTraitKeys(loc.crate.edition));
  for (const n of risk.standard)
    for (const k of standardTraitsNamed(n)) traits.add(k);
  const table = rustStdTable();
  for (const trait of traits)
    if (table.uncertain.has(`R|${trait}|${name}`)) return;
  return traits;
}

/**
 * No trait method in scope comes before the autoref step: none taking the
 * receiver by value (`shared`, `mutable` forms of an owned receiver), or,
 * for a `&mut` receiver reaching a `&self` method (`mutable` here), none of
 * that name at all.
 */
function autorefClear(
  st: RustResolver,
  name: string,
  form: string,
  key: string | undefined,
  loc: Place,
  site: Site,
): boolean {
  if (blanketMethods().value.has(name)) return false;
  if (form === "mutable" && blanketMethods().ref.has(name)) return false;
  const traits = scopeTraits(st, name, loc, site, key !== undefined);
  if (!traits) return false;
  for (const trait of traits)
    for (const item of stdTraitItems(trait, name)) {
      if (item.receiver === "none" || item.receiver === "type") continue;
      if (form === "mutable") return false;
      if (
        item.receiver !== "shared" &&
        (key === undefined || stdMayImplement(key, trait))
      )
        return false;
    }
  return true;
}

/**
 * An inherent method whose impl bounds are unproved is still the one called
 * when it is the probe's only candidate: rustc drops a candidate whose impl
 * bounds fail and moves on to trait methods and later deref steps. So no
 * trait in scope may have an item of the name, and the type has no deref.
 */
function soleCandidate(
  st: RustResolver,
  name: string,
  key: string,
  loc: Place,
  site: Site,
): boolean {
  return (
    !referenceMethodNames().has(name) &&
    !stdMayImplement(key, "core::ops::deref::Deref") &&
    autorefClear(st, name, "mutable", key, loc, site)
  );
}

/** A method call's type on a std receiver: its table result, substituted. */
export function stdMethodType(
  st: RustResolver,
  t: Typed,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
): Typing {
  const receiver = coreReceiver(st, t);
  const selected = receiver
    ? stdMethodAt(st, receiver, name, arity, loc, site)
    : checkoutTraitAt(st, t, name, arity, loc, site);
  if (!selected) return { gap: "receiver-method-unresolved" };
  if (!selected.available) return { gap: "std-method-version-unverified" };
  return stdResult(st, selected.returns, selected.params, selected.self, t);
}

/**
 * A std path call's type: a free function, or a type's one inherent
 * associated function. A type's own parameters are not fixed by the path.
 */
export function stdPathType(
  st: RustResolver,
  path: string,
  arity: number,
  loc: Place,
  scope: string,
  site: Site,
): Typing {
  const edition = loc.crate.edition;
  path = withoutTurbofish(path);
  if (!edition || /[<(]/.test(path)) return { gap: "callee-unresolved" };
  const target = libraryAt(
    st,
    { kind: "calls", targetName: path, file: site.file } as GraphLink,
    { pathSyntax: path },
    loc,
    scope,
  );
  if (target?.ecosystem !== "rust-std" || !target.symbol)
    return { gap: "callee-unresolved" };
  const floor = compilerFloor(edition, loc.crate.rustVersionMinor);
  const at = { loc, scope, generics: "" };
  const items = stdPathItems(target.unit, target.symbol);
  if (items.length === 1 && items[0]!.kind === "f") {
    const fn = stdFunction(items[0]!.key);
    if (!fn || fn.arity !== arity || !stableBy(items[0]!.since, floor))
      return { gap: "callee-unresolved" };
    return stdResult(st, fn.returns, new Map(), "_", at);
  }
  const parts = target.symbol.split("::");
  const owners = stdPathItems(target.unit, parts.slice(0, -1).join("::"));
  const owner = owners[0];
  if (
    owners.length !== 1 ||
    !owner ||
    !["s", "S", "e", "u"].includes(owner.kind)
  )
    return { gap: "callee-unresolved" };
  const found = stdMethods(owner.key, parts.at(-1)!);
  const method = found[0];
  if (
    found.length !== 1 ||
    !method ||
    method.receiver !== "none" ||
    method.arity !== arity ||
    !stableBy(method.since, floor)
  )
    return { gap: "callee-unresolved" };
  const own = parameterNames(
    rustStdTable().types.get(owner.key)?.generics ?? "",
  );
  return stdResult(
    st,
    method.returns,
    new Map(),
    stdText(
      owner.key,
      own.map(() => "_"),
    ),
    at,
  );
}
