// SPDX-License-Identifier: MIT
/**
 * Method names of standard traits by when a candidate can come before an
 * autoref'd inherent method, from the generated standard library table:
 * `value` (by-value and other `self` forms) can precede a `&self` inherent
 * method, `ref` (`&self`) a `&mut self` one. A trait's supertraits count, and
 * unstable items do not: rustc skips them while a stable candidate exists.
 */
import { preludeTraitKeys, standardTraitsNamed } from "./library-std.js";
import {
  rustStdTable,
  stdKeyStable,
  stdPathItems,
  stdTraitMembers,
  type StdTraitItem,
} from "./std-table.js";
import { moduleTable } from "./owned-caches.js";

export type TraitMethodSets = {
  value: ReadonlySet<string>;
  ref: ReadonlySet<string>;
};

const keyPattern =
  /(?:core|alloc|std)(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)+/gu;

const sets = new Map<string, TraitMethodSets | undefined>();
moduleTable(
  "std-trait-methods.sets",
  () => sets,
  () => sets.clear(),
);
/** The method sets of one trait key, or undefined when they are unknown. */
function keySets(key: string): TraitMethodSets | undefined {
  if (sets.has(key)) return sets.get(key);
  const value = new Set<string>(),
    ref = new Set<string>();
  let known = true;
  const seen = new Set<string>();
  const visit = (trait: string) => {
    if (seen.has(trait)) return;
    seen.add(trait);
    const items = stdTraitMembers(trait);
    const type = rustStdTable().types.get(trait);
    if (!type || hasUncertain(trait)) known = false;
    for (const item of items) add(item);
    const supers = /super: ([^;]*)/.exec(type?.flags ?? "")?.[1] ?? "";
    for (const s of supers.match(keyPattern) ?? []) visit(s);
  };
  const add = (item: StdTraitItem) => {
    if (typeof item.since !== "number") return;
    if (item.receiver === "owned" || item.receiver === "other")
      value.add(item.name);
    else if (item.receiver === "shared") ref.add(item.name);
  };
  visit(key);
  const result = known ? { value, ref } : undefined;
  sets.set(key, result);
  return result;
}

const hasUncertain = (trait: string) =>
  [...rustStdTable().uncertain].some((u) => u.startsWith(`R|${trait}|`));

function union(keys: readonly string[]): TraitMethodSets | undefined {
  const value = new Set<string>(),
    ref = new Set<string>();
  for (const key of keys) {
    const s = keySets(key);
    if (!s) return undefined;
    for (const x of s.value) value.add(x);
    for (const x of s.ref) ref.add(x);
  }
  return { value, ref };
}

let preludes: Map<string, string[]> | undefined;
moduleTable(
  "std-trait-methods.preludes",
  () => preludes,
  () => (preludes = undefined),
);
/** Prelude traits of every edition (std and core) by name. */
function preludeTraits(): Map<string, string[]> {
  if (!preludes) {
    preludes = new Map();
    for (const edition of ["2015", "2018", "2021", "2024"] as const)
      for (const key of preludeTraitKeys(edition)) {
        const name = key.slice(key.lastIndexOf("::") + 2);
        const list = preludes.get(name) ?? [];
        if (!list.includes(key)) list.push(key);
        preludes.set(name, list);
      }
  }
  return preludes;
}

/** A prelude trait's methods (any edition), by the trait's name. */
export function preludeTraitMethods(name: string): TraitMethodSets | undefined {
  const keys = preludeTraits().get(name);
  return keys ? union(keys) : undefined;
}

/** Every prelude trait's methods together. */
export function allPreludeTraitMethods(): TraitMethodSets {
  return (
    union([...preludeTraits().values()].flat()) ?? {
      value: new Set(),
      ref: new Set(),
    }
  );
}

/**
 * A standard trait's methods by its name; every std trait of that name
 * counts (`fmt::Write` and `io::Write`). Undefined for no such trait.
 */
export function standardTraitMethods(
  name: string,
): TraitMethodSets | undefined {
  const keys = standardTraitsNamed(name);
  return keys.length ? union(keys) : undefined;
}

let blanket: TraitMethodSets | undefined;
moduleTable(
  "std-trait-methods.blanket",
  () => blanket,
  () => (blanket = undefined),
);
/**
 * Methods of std blanket impls (`impl<T: Display> ToString for T`) that a
 * checkout type may meet: the trait and every bound on the impl stable.
 */
export function blanketMethods(): TraitMethodSets {
  if (blanket) return blanket;
  const keys = new Set<string>();
  for (const impl of rustStdTable().impls.get("*") ?? []) {
    const trait = impl.trait.replace(/<.*$/, "");
    const bounds = impl.implType.match(keyPattern) ?? [];
    if (stdKeyStable(trait) && bounds.every((b) => stdKeyStable(b)))
      keys.add(trait);
  }
  const value = new Set<string>(),
    ref = new Set<string>();
  for (const key of keys)
    for (const item of stdTraitMembers(key)) {
      if (typeof item.since !== "number") continue;
      if (item.receiver === "owned" || item.receiver === "other")
        value.add(item.name);
      else if (item.receiver === "shared") ref.add(item.name);
    }
  blanket = { value, ref };
  return blanket;
}

let reference: ReadonlySet<string> | undefined;
moduleTable(
  "std-trait-methods.reference",
  () => reference,
  () => (reference = undefined),
);
/**
 * Methods every reference type has whatever its referent: items of std
 * traits implemented for `&T` or `&mut T` with no bound on `T` beyond its
 * sizedness (`Deref`, `DerefMut`, `fmt::Pointer`, `Clone` for `&T`), and the
 * blanket impls'. A borrowed receiver can reach one of them before its
 * referent's own method.
 */
export function referenceMethodNames(): ReadonlySet<string> {
  if (reference) return reference;
  const names = new Set([...blanketMethods().value, ...blanketMethods().ref]);
  const sizedness = /^\??core::marker::(?:Sized|PointeeSized|MetaSized)$/;
  for (const owner of ["&", "&mut"])
    for (const impl of rustStdTable().impls.get(owner) ?? []) {
      const trait = impl.trait.replace(/<.*$/, "");
      const bounds =
        impl.implType.match(/\??(?:core|alloc|std)(?:::\w+)+/g) ?? [];
      if (!stdKeyStable(trait) || !bounds.every((b) => sizedness.test(b)))
        continue;
      for (const item of stdTraitMembers(trait))
        if (
          typeof item.since === "number" &&
          item.receiver !== "type" &&
          item.receiver !== "none"
        )
          names.add(item.name);
    }
  reference = names;
  return names;
}

/**
 * Every method name a std path brings into scope as a trait (all receiver
 * forms, supertraits included); empty for a path that names no trait,
 * undefined when the table cannot say.
 */
export function standardTraitNames(
  unit: string,
  parts: readonly string[],
): ReadonlySet<string> | undefined {
  const items = stdPathItems(unit, parts.join("::"));
  if (!items.length) return undefined;
  const names = new Set<string>();
  for (const trait of items.filter((p) => p.kind === "r")) {
    const own = standardKeyNames(trait.key);
    if (!own) return undefined;
    for (const name of own) names.add(name);
  }
  return names;
}

/**
 * Every method name of a std trait by its table key, supertraits included;
 * undefined when the table cannot say.
 */
export function standardKeyNames(key: string): ReadonlySet<string> | undefined {
  const names = new Set<string>();
  const seen = new Set<string>();
  const visit = (key: string): boolean => {
    if (seen.has(key)) return true;
    seen.add(key);
    if (hasUncertain(key) || !rustStdTable().types.get(key)) return false;
    for (const item of stdTraitMembers(key))
      if (item.receiver !== "type" && item.receiver !== "none")
        names.add(item.name);
    const supers =
      /super: ([^;]*)/.exec(rustStdTable().types.get(key)?.flags ?? "")?.[1] ??
      "";
    return (supers.match(keyPattern) ?? []).every(visit);
  };
  return visit(key) ? names : undefined;
}

/**
 * The one method `name` of the std trait a path names, from the trait and
 * its supertraits: null when none declares it, undefined when the table
 * cannot say or several do.
 */
export function standardTraitMember(
  unit: string,
  parts: readonly string[],
  name: string,
): StdTraitItem | null | undefined {
  const traits = stdPathItems(unit, parts.join("::")).filter(
    (p) => p.kind === "r",
  );
  if (traits.length !== 1) return undefined;
  return standardKeyMember(traits[0]!.key, name);
}

/** The same for a std trait by its table key (a prelude trait). */
export function standardKeyMember(
  trait: string,
  name: string,
): StdTraitItem | null | undefined {
  const found: StdTraitItem[] = [];
  const seen = new Set<string>();
  const visit = (key: string): boolean => {
    if (seen.has(key)) return true;
    seen.add(key);
    if (hasUncertain(key) || !rustStdTable().types.get(key)) return false;
    for (const item of stdTraitMembers(key))
      if (
        item.name === name &&
        item.receiver !== "type" &&
        item.receiver !== "none"
      )
        found.push(item);
    const supers =
      /super: ([^;]*)/.exec(rustStdTable().types.get(key)?.flags ?? "")?.[1] ??
      "";
    return (supers.match(keyPattern) ?? []).every(visit);
  };
  if (!visit(trait) || found.length > 1) return undefined;
  return found[0] ?? null;
}
