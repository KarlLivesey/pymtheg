// SPDX-License-Identifier: MIT
/** Whether a trait method may compete with an inherent one. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { preludeTraitKeys } from "./library-std.js";
import { lookupMode } from "./resolve-attributes.js";
import {
  compact,
  data,
  inertItemAttributes,
  lastSegment,
  str,
} from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace, qualified } from "./resolve-layout.js";
import { lazyCompute, lazyHit } from "./resolve-lazy.js";
import { sourceModuleNames, sourceTraitNames } from "./library-registry.js";
import { findUsePath } from "./resolve-lookup-path.js";
import { scopedMembers, unknownMethods } from "./resolve-members.js";
import { parentScope, standardPath } from "./resolve-methods.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Place, TraitRisk } from "./resolve-types.js";
import {
  allPreludeTraitMethods,
  blanketMethods,
  preludeTraitMethods,
  standardTraitMethods,
  type TraitMethodSets,
} from "./std-trait-methods.js";

/**
 * Traits a `use` could bring into scope from `scope` up to its module:
 * standard traits by name, any checkout-resolved name (whose traits are
 * known), and anything else as an unknown trait source.
 */
export function traitRisk(
  st: RustResolver,
  scope: string,
  place: Place,
): TraitRisk {
  const mode = lookupMode(st);
  const key = `${place.file}|${place.crate.root}|${place.local}|${scope}|${mode}`;
  const cached = lazyHit(st, st.riskCache, "risk", key);
  if (cached) return cached;
  return lazyCompute(st, st.riskCache, "risk", key, () => {
    // C-36: the risk is the union over every scope the glob imports reach.
    // A union does not depend on where the walk entered a glob chain or
    // cycle, so the cached answer is the same whichever caller asks first.
    // An earlier walk stopped at three nested globs and counted a provisional
    // answer for a scope already being walked, which depended on the caller.
    const risk: TraitRisk = {
      other: false,
      names: new Set(),
      standard: new Set(),
      standardGlob: false,
      glob: false,
      checkoutTraits: new Set(),
    };
    const visited = new Set<string>();
    const visit = (scope: string, place: Place) => {
      const at = `${place.file}|${place.crate.root}|${place.local}|${scope}|${mode}`;
      if (visited.has(at)) return;
      visited.add(at);
      const known = lazyHit(st, st.riskCache, "risk", at);
      if (known) {
        risk.other ||= known.other;
        for (const n of known.names) risk.names.add(n);
        risk.standardGlob ||= known.standardGlob;
        risk.glob ||= known.glob;
        for (const n of known.standard) risk.standard.add(n);
        for (const t of known.checkoutTraits) risk.checkoutTraits.add(t);
        return;
      }
      let s = scope;
      while (true) {
        for (const t of traitsDeclaredIn(st, place.file, s))
          risk.checkoutTraits.add(t);
        if (
          st.opaqueScopes.has(`${place.crate.root}|${qualified(st, place, s)}`)
        )
          risk.other = true;
        for (const l of st.importsInScope.get(`${place.file}|${s}`) ?? []) {
          const d = data(l);
          if (d.externCrate) continue;
          const raw = compact(l.targetName).replace(/::\*$/, "");
          if (d.glob) risk.glob = true;
          if (standardPath(st, raw, place, s)) {
            if (d.glob) risk.standardGlob = true;
            else risk.standard.add(lastSegment(raw));
            continue;
          }
          if (d.glob) {
            const target = find(st, raw, place, s, "type");
            if (
              !target.complete ||
              !target.symbols.length ||
              target.failedFiles?.length
            ) {
              const library = asLibrary(st, () =>
                find(st, raw, place, s, "type"),
              );
              if (!sourceGlobTraits(library, risk)) risk.other = true;
              continue;
            }
            for (const m of target.symbols) {
              if (m.kind === "enum") continue;
              const bodies =
                m.kind !== "module"
                  ? []
                  : data(m).unit
                    ? [st.roots.get(m.file)!].filter(Boolean)
                    : (st.modulePlaces.get(m.id) ?? []);
              if (!bodies.length) risk.other = true;
              for (const body of bodies) visit(body.local, body);
            }
            continue;
          }
          const name = compact(l.targetName);
          st.activeMacroImports.push(l);
          let r: Found;
          try {
            r = findUsePath(
              st,
              name,
              place,
              s,
              "import",
              new Set(),
              true,
              false,
              !name.includes("::") && d.alias === name,
            );
          } finally {
            st.activeMacroImports.pop();
          }
          for (const t of r.symbols)
            if (t.kind === "trait") risk.checkoutTraits.add(t);
          if (
            (!r.complete ||
              !r.symbols.length ||
              r.failedFiles?.length ||
              r.possibleImportNames?.length) &&
            !(r.symbols.length && settledType(st, l, name, place, s))
          )
            if (
              r.symbols.length ||
              !sourceImportTraits(
                asLibrary(st, () => {
                  st.activeMacroImports.push(l);
                  try {
                    return findUsePath(
                      st,
                      name,
                      place,
                      s,
                      "import",
                      new Set(),
                      true,
                      false,
                      !name.includes("::") && d.alias === name,
                    );
                  } finally {
                    st.activeMacroImports.pop();
                  }
                }),
                risk,
              )
            )
              risk.other = true;
        }
        if (!s || s === place.local || !s.startsWith(place.local)) break;
        s = parentScope(st, s);
      }
    };
    visit(scope, place);
    return risk;
  });
}

/**
 * A checkout import whose type namespace is settled: a trait is the only
 * item that brings methods into scope, and a trait is a type, so what the
 * import binds in the other namespaces cannot add one.
 */
function settledType(
  st: RustResolver,
  l: GraphLink,
  name: string,
  place: Place,
  scope: string,
): boolean {
  st.activeMacroImports.push(l);
  try {
    const r = findUsePath(
      st,
      name,
      place,
      scope,
      "importType",
      new Set(),
      true,
      false,
      !name.includes("::") && data(l).alias === name,
    );
    return r.complete && !r.failedFiles?.length && !r.library;
  } finally {
    st.activeMacroImports.pop();
  }
}

/**
 * A method of an impl whose self type is not a checkout type could be a
 * candidate at a site with this risk, unless it implements a checkout trait
 * the site does not have in scope: a trait's methods are found only where
 * the trait is in scope.
 */
export function mayBeCandidate(
  st: RustResolver,
  m: GraphSymbol,
  risk: TraitRisk,
): boolean {
  const impl = st.memberOwners.get(m.id);
  if (!impl || impl.kind !== "impl" || !str(data(impl).trait)) return true;
  const key = `${impl.id}|${lookupMode(st)}`;
  let trait = st.implTraits.get(key);
  if (trait === undefined) {
    trait = implTrait(st, impl);
    st.implTraits.set(key, trait);
  }
  // A std trait's impl declares only that trait's items (E0407), which
  // the probe already weighs wherever the trait is in scope.
  if (trait === "std") return false;
  return !trait || risk.checkoutTraits.has(trait);
}

/**
 * The method's impl is written for a checkout struct, enum or union (not a
 * reference, pointer, trait object or parameter) wherever it is placed, so
 * its methods are found only on receivers of that type.
 */
export function ownCheckoutSelf(st: RustResolver, m: GraphSymbol): boolean {
  const impl = st.memberOwners.get(m.id);
  if (!impl || impl.kind !== "impl") return false;
  const key = `${impl.id}|${lookupMode(st)}`;
  let own = st.implOwnSelf.get(key);
  if (own === undefined) {
    const written = compact(str(data(impl).implType));
    const scope = str(data(impl).scope);
    const places = ownerPlace(st, impl.file, scope);
    const head = written.replace(/^::/, "").split(/::|</)[0]!;
    const generics = ((data(impl).generics ?? []) as string[]).map(compact);
    own =
      !!places.length &&
      !generics.includes(head) &&
      /^(?:::)?[\p{ID_Start}_][\p{ID_Continue}_]*(?:::[\p{ID_Start}_][\p{ID_Continue}_]*)*(?:<.*>)?$/u.test(
        written,
      ) &&
      places.every((place) => {
        const f = find(
          st,
          written.replace(/<[\s\S]*$/, ""),
          place,
          scope,
          "type",
        );
        return (
          f.complete &&
          !f.failedFiles?.length &&
          f.symbols.length > 0 &&
          f.symbols.every((t) => ["struct", "enum", "union"].includes(t.kind))
        );
      });
    st.implOwnSelf.set(key, own);
  }
  return own;
}

/**
 * The one checkout trait an impl implements wherever it is placed, "std"
 * for a std trait, or null when it is neither or not settled.
 */
function implTrait(
  st: RustResolver,
  impl: GraphSymbol,
): GraphSymbol | "std" | null {
  const path = compact(str(data(impl).trait)).replace(/<[\s\S]*$/, "");
  const scope = str(data(impl).scope);
  const places = ownerPlace(st, impl.file, scope);
  if (
    places.length &&
    places.every(
      (place) =>
        !find(st, path, place, scope, "type").symbols.length &&
        stdTrait(st, path, place, scope),
    )
  )
    return "std";
  let trait: GraphSymbol | null = null;
  for (const place of places) {
    const f = find(st, path, place, scope, "type");
    const t = f.symbols[0];
    if (
      !t ||
      !f.complete ||
      f.failedFiles?.length ||
      f.symbols.length !== 1 ||
      t.kind !== "trait" ||
      (trait && trait !== t)
    )
      return null;
    trait = t;
  }
  return trait;
}

/** A trait path naming a std trait: written as a std path, or a prelude trait. */
function stdTrait(
  st: RustResolver,
  path: string,
  place: Place,
  scope: string,
): boolean {
  const f = asLibrary(st, () => find(st, path, place, scope, "type"));
  if (
    f.complete &&
    !f.symbols.length &&
    !f.failedFiles?.length &&
    f.library?.unit.ecosystem === "rust-std"
  )
    return true;
  const edition = place.crate.edition;
  return (
    !path.includes("::") &&
    !!edition &&
    [...preludeTraitKeys(edition)].some(
      (key) => key.split("::").pop() === path,
    ) &&
    preludeType(st, path, place, scope)
  );
}

/** The checkout traits declared directly in one lexical scope of a file. */
function traitsDeclaredIn(
  st: RustResolver,
  file: string,
  scope: string,
): GraphSymbol[] {
  if (!st.traitsByScope) {
    st.traitsByScope = new Map();
    for (const t of st.symbols)
      if (t.kind === "trait") {
        const key = `${t.file}|${str(data(t).scope)}`;
        st.traitsByScope.set(key, [...(st.traitsByScope.get(key) ?? []), t]);
      }
  }
  return st.traitsByScope.get(`${file}|${scope}`) ?? [];
}

/** A lookup that may answer with a library binding. */
function asLibrary(st: RustResolver, lookup: () => Found): Found {
  const previous = st.libraryLookup;
  st.libraryLookup = true;
  try {
    return lookup();
  } finally {
    st.libraryLookup = previous;
  }
}

/**
 * A third-party import whose crate source settles which trait methods it
 * brings into scope: their names join the risk. False when it does not.
 */
function sourceImportTraits(r: Found, risk: TraitRisk): boolean {
  const source = r.library?.source;
  // The source settles what the path names in every namespace, so a binding
  // whose only doubt is its namespace still answers (`pub use ropey::Rope`).
  const settled =
    r.complete ||
    (r.reason ?? "")
      .split(/;\s*/)
      .every((reason) => reason === "namespace-binding-unverified");
  if (
    !source ||
    !settled ||
    r.symbols.length ||
    r.failedFiles?.length ||
    !r.library!.parts.length
  )
    return false;
  const names = sourceTraitNames(source, r.library!.parts);
  if (!names) return false;
  for (const n of names) risk.names.add(n);
  return true;
}

/** The same for a glob import of a third-party module. */
function sourceGlobTraits(target: Found, risk: TraitRisk): boolean {
  const source = target.library?.source;
  if (!source || !target.complete || target.symbols.length) return false;
  const parts = target.library!.parts;
  const members = sourceModuleNames(source, parts);
  if (!members) return false;
  const names = new Set<string>();
  for (const member of members) {
    const found = sourceTraitNames(source, [...parts, member]);
    if (!found) return false;
    for (const n of found) names.add(n);
  }
  for (const n of names) risk.names.add(n);
  return true;
}

export function implementedOutside(
  st: RustResolver,
  t: GraphSymbol,
): {
  names: Set<string>;
  unknown: boolean;
} {
  const outsideKey = `${t.id}|${lookupMode(st)}`;
  const cached = lazyHit(st, st.outsideCache, "outside", outsideKey);
  if (cached) return cached;
  return lazyCompute(st, st.outsideCache, "outside", outsideKey, () =>
    implementedOutsideUncached(st, t),
  );
}

export function implementedOutsideUncached(
  st: RustResolver,
  t: GraphSymbol,
): {
  names: Set<string>;
  unknown: boolean;
} {
  const names = new Set([
    ...(st.foreignTraits.get(t.id) ?? []),
    ...st.unknownForeignTraits,
  ]);
  let unknown = false;
  for (const a of (data(t).attributes ?? []) as string[]) {
    const head = /^#!?\[\s*([\w]+)/.exec(a)?.[1] ?? "";
    if (head === "cfg_attr") {
      const inner = a.replace(/^#!?\[\s*cfg_attr\s*\(/, "");
      const parts = inner.slice(inner.indexOf(",") + 1);
      if (
        /\b(?!derive\b|doc\b|allow\b)[A-Za-z_]\w*\s*[([\]]/.test(
          parts.replace(/derive\s*\([^()]*\)/g, ""),
        ) ||
        !/\(/.test(parts)
      )
        unknown = true;
    } else if (!inertItemAttributes.has(head)) unknown = true;
    for (const m of a.matchAll(/\bderive\s*\(([^()]*)\)/g))
      for (const x of m[1]!.split(","))
        if (x.trim()) {
          names.add(lastSegment(x));
          if (!st.standardDerives.has(lastSegment(x))) unknown = true;
        }
  }
  return { names, unknown };
}

/** C-10: no by-value (or, for `&mut self`, `&self`) trait candidate. */
export function autorefClear(
  st: RustResolver,
  name: string,
  form: string,
  types: readonly GraphSymbol[],
  loc: Place,
  site: { file: string; scope: string },
): boolean {
  if (blanketMethods().value.has(name)) return false;
  if (form === "mutable" && blanketMethods().ref.has(name)) return false;
  if (unknownMethods(st, loc.crate.root, name).length) return false;
  // Unreadable code in reach could declare or import a candidate.
  if (relevantFailures(st, loc.crate.root).length) return false;
  if (loc.file !== site.file) return false;
  const risk = traitRisk(st, site.scope, loc);
  if (risk.other || risk.names.has(name)) return false;
  // A checkout trait's method competes only where the trait is in scope.
  for (const trait of risk.checkoutTraits)
    if (scopedMembers(st, trait).some((m) => m.name === name)) return false;
  for (const t of types) {
    // A written impl of a trait whose methods are not known (it resolves
    // neither to the checkout nor to a known standard trait) is unproved.
    for (const trait of [
      ...(st.foreignTraits.get(t.id) ?? []),
      ...st.unknownForeignTraits,
    ])
      if (!preludeTraitMethods(trait) && !standardTraitMethods(trait))
        return false;
    const { names, unknown } = implementedOutside(st, t);
    if (unknown && (risk.standardGlob || risk.standard.size)) return false;
    // Code generated next to the type can declare a trait in its module.
    if (unknown && (t.file === site.file || risk.glob)) return false;
    const value = new Set<string>(),
      ref = new Set<string>();
    const add = (table: TraitMethodSets) => {
      for (const x of table.value) value.add(x);
      for (const x of table.ref) ref.add(x);
    };
    if (unknown) add(allPreludeTraitMethods());
    for (const trait of names) {
      const prelude = preludeTraitMethods(trait);
      if (prelude) {
        add(prelude);
        continue;
      }
      if (!risk.standardGlob && !risk.standard.has(trait)) continue;
      const standard = standardTraitMethods(trait);
      if (!standard) return false;
      add(standard);
    }
    if (value.has(name)) return false;
    if (form === "mutable" && ref.has(name)) return false;
  }
  return true;
}

/** A bare standard prelude type name not rebound at this scope. */
export function preludeType(
  st: RustResolver,
  name: string,
  loc: Place,
  scope: string,
): boolean {
  if (loc.noImplicitPrelude) return false;
  const f = find(st, name, loc, scope, "type");
  if (
    !f.complete ||
    f.symbols.length ||
    f.failedFiles?.length ||
    f.possibleImportNames?.length
  )
    return false;
  let s = scope;
  while (true) {
    for (const l of st.importsInScope.get(`${loc.file}|${s}`) ?? [])
      if (
        data(l).glob ||
        compact(str(data(l).alias)) === name ||
        lastSegment(l.targetName) === name
      )
        return false;
    if (!s || s === loc.local || !s.startsWith(loc.local)) break;
    s = parentScope(st, s);
  }
  return true;
}
