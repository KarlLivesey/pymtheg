// SPDX-License-Identifier: MIT
/**
 * The method probe on a standard library receiver, read from the generated
 * table, and the types such calls return. Follows the reference's probe
 * order ("Method call expressions"): at the receiver's own type an inherent
 * method wins over trait methods; an owned receiver reaches a `&self` or
 * `&mut self` inherent method only at the autoref step, after every trait
 * method in scope that takes the receiver by value.
 */
import type { GraphLink } from "../../types.js";
import {
  compilerFloor,
  methodSince,
  methodSymbol,
  stdSplitOwner,
  tableMinor,
  inherentMethod,
} from "./core-methods.js";
import { preludeTraitKeys, standardTraitsNamed } from "./library-std.js";
import {
  blanketRefMethods,
  blanketValueMethods,
  data,
} from "./resolve-common.js";
import { coreReceiver, type StdReceiver } from "./resolve-core-receiver.js";
import { possible } from "./resolve-lazy.js";
import { libraryAt } from "./resolve-library.js";
import { referenceMethodNames } from "./resolve-methods.js";
import { scopedMembers, unknownMethods } from "./resolve-members.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import type { RustResolver } from "./resolve-state.js";
import { parameterNames, stdResult, stdText } from "./resolve-std-types.js";
import { traitRisk } from "./resolve-trait-risk.js";
import type { Place, Typed, Typing } from "./resolve-types.js";
import {
  rustStdTable,
  stableBy,
  type StdMethod,
  stdFunction,
  stdMayImplement,
  stdMethods,
  stdPathItems,
  stdTraitItems,
} from "./std-table.js";

export type StdSelection = {
  method: StdMethod;
  /** The impl's parameters, in the receiver type's order. */
  params: string[];
  symbol: string;
  unit: string;
  /** False when the compiler floor cannot prove the method is the one called. */
  available: boolean;
};

/** The inherent method a call on a std receiver selects, if provable. */
export function stdMethodAt(
  st: RustResolver,
  receiver: StdReceiver,
  name: string,
  arity: number,
  loc: Place,
  site: { file: string; scope: string },
): StdSelection | undefined {
  const edition = loc.crate.edition;
  if (!edition) return;
  const found = inherentMethod(receiver.key, name, arity);
  if (!found) return;
  const { method, params, bounded } = found;
  const form = method.receiver,
    borrow = receiver.borrow;
  const reached =
    ((!bounded || soleCandidate(st, name, receiver.key, loc, site)) &&
      form === borrow) ||
    (borrow === "owned" &&
      (form === "shared" || form === "mutable") &&
      autorefClear(st, name, form, receiver.key, loc, site)) ||
    (borrow === "mutable" &&
      form === "shared" &&
      !referenceMethodNames.has(name) &&
      autorefClear(st, name, "mutable", receiver.key, loc, site));
  if (!reached) return;
  const floor = compilerFloor(edition, loc.crate.rustVersionMinor);
  const noStd = mayBeNoStd(st, loc);
  // Without std, a method alloc or std declares is not the crate's to call.
  if (noStd && method.unit !== "core") return;
  return {
    method,
    params,
    symbol: methodSymbol(receiver.key, method),
    unit: method.unit,
    available:
      floor >= methodSince(receiver.key, method) &&
      (!noStd ||
        floor >= tableMinor() ||
        !stdSplitOwner(receiver.key) ||
        !competingTraitMethod(st, name, loc, site.scope)),
  };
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
  return risk.other || risk.glob || risk.standard.size > 0;
}

/**
 * No trait method in scope comes before the autoref step: none taking the
 * receiver by value (`shared`, `mutable` forms of an owned receiver), or,
 * for a `&mut` receiver reaching a `&self` method (`mutable` here), none of
 * that name at all. Standard traits come from the edition's preludes and
 * the scope's std imports; any other trait source refuses.
 */
function autorefClear(
  st: RustResolver,
  name: string,
  form: string,
  key: string,
  loc: Place,
  site: { file: string; scope: string },
): boolean {
  if (blanketValueMethods.has(name)) return false;
  if (form === "mutable" && blanketRefMethods.has(name)) return false;
  st.checkoutTraitMethodNames ??= new Set(
    st.symbols
      .filter((s) => s.kind === "trait")
      .flatMap((s) => scopedMembers(st, s))
      .map((m) => m.name),
  );
  if (st.checkoutTraitMethodNames.has(name)) return false;
  if (unknownMethods(st, loc.crate.root, name).length) return false;
  if (relevantFailures(st, loc.crate.root).length) return false;
  if (loc.file !== site.file || !loc.crate.edition) return false;
  const risk = traitRisk(st, site.scope, loc);
  if (risk.other || risk.standardGlob) return false;
  const traits = new Set(preludeTraitKeys(loc.crate.edition));
  for (const n of risk.standard)
    for (const k of standardTraitsNamed(n)) traits.add(k);
  const table = rustStdTable();
  for (const trait of traits) {
    if (table.uncertain.has(`R|${trait}|${name}`)) return false;
    for (const item of stdTraitItems(trait, name)) {
      if (item.receiver === "none" || item.receiver === "type") continue;
      if (form === "mutable") return false;
      if (item.receiver !== "shared" && stdMayImplement(key, trait))
        return false;
    }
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
  site: { file: string; scope: string },
): boolean {
  return (
    !referenceMethodNames.has(name) &&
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
  site: { file: string; scope: string },
): Typing {
  const receiver = coreReceiver(st, t);
  if (!receiver) return { gap: "receiver-method-unresolved" };
  const selected = stdMethodAt(st, receiver, name, arity, loc, site);
  if (!selected) return { gap: "receiver-method-unresolved" };
  if (!selected.available) return { gap: "std-method-version-unverified" };
  const params = new Map(
    selected.params.map((p, i) => [p, receiver.args[i] ?? "_"]),
  );
  return stdResult(st, selected.method.returns, params, receiver.self, t);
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
  site: { file: string; scope: string },
): Typing {
  const edition = loc.crate.edition;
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
