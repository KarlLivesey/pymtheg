// SPDX-License-Identifier: MIT
/**
 * Method calls on trait objects and `impl Trait` values: `s.save()` with
 * `s: &dyn Saver`, `Box<dyn Saver>`, `Rc`/`Arc<dyn Saver>`, `impl Saver`.
 *
 * The call goes through the trait's method; the implementations are separate
 * `implements` links. rustc assembles a trait object's methods (its trait's
 * and its supertraits') as inherent candidates of `dyn Trait`, and an
 * `impl Trait` value's as the bound candidates of its type parameter
 * (Reference, "Method call expressions"; confirmed with rustc 1.98):
 * - When the method takes `self` the way the value is held (`&self` on a
 *   `&dyn Trait`, `&mut self` on a `&mut dyn Trait`), it is found at the
 *   first probe step, before any trait merely in scope at that step.
 * - Otherwise it is found at a later step, where a trait in scope with a
 *   method of that name, a standard blanket method, or unread code could
 *   come first: definite only when none can.
 * A same-named inherent `impl dyn Trait` method can make the call ambiguous.
 */
import type {
  AddedLink,
  GraphLink,
  GraphSymbol,
  LibraryTarget,
  LinkResolution,
} from "../../types.js";
import { sourceTraitMember } from "./library-registry.js";
import { sitePlaces } from "./resolve-layout.js";
import { typing } from "./resolve-typing.js";
import { decided } from "./resolve-attributes.js";
import { compact, data, keyed, str, unique } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { itemPresence } from "./resolve-lazy.js";
import { scopedMembers, unknownMethods } from "./resolve-members.js";
import { receiverForm } from "./resolve-bounds.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import type { RustResolver } from "./resolve-state.js";
import { preludeType, traitRisk } from "./resolve-trait-risk.js";
import type { Data, Found, Place } from "./resolve-types.js";
import { declarationPlace, isGap } from "./resolve-typing-steps.js";
import {
  allPreludeTraitMethods,
  blanketMethods,
  referenceMethodNames,
  standardKeyMember,
  standardKeyNames,
  standardTraitMember,
  standardTraitMethods,
} from "./std-trait-methods.js";
import { compilerFloor } from "./core-methods.js";
import { preludePath, preludeTraitKeys, standardHome } from "./library-std.js";
import { inherentReached, mayBeNoStd } from "./resolve-std-probe.js";
import {
  rustStdTable,
  stableBy,
  stdPathItems,
  type StdTraitItem,
} from "./std-table.js";
import { moduleTable } from "./owned-caches.js";

/**
 * A standard pointer: a stable std type whose `Deref` impl, written for every
 * instance, has its first parameter as `Target` (std table); `mutable` when a
 * `DerefMut` impl for every instance exists too. `paths` are the stable
 * public paths naming it.
 */
export type StdPointer = { key: string; paths: string[]; mutable: boolean };

let pointers: Map<string, StdPointer[]> | undefined;
moduleTable(
  "resolve-trait-objects.pointers",
  () => pointers,
  () => (pointers = undefined),
);
/** The standard pointers by their last name. */
export function stdPointers(): ReadonlyMap<string, StdPointer[]> {
  if (pointers) return pointers;
  pointers = new Map();
  const table = rustStdTable();
  const paths = new Map<string, string[]>();
  for (const [at, items] of table.paths) {
    const [unit, path] = at.split("|") as [string, string];
    for (const item of items)
      if (typeof item.since === "number")
        paths.set(item.key, [
          ...(paths.get(item.key) ?? []),
          `${unit}::${path}`,
        ]);
  }
  for (const [owner, impls] of table.impls) {
    const every = (trait: string) =>
      !table.uncertain.has(`I|${owner}|${trait}`) &&
      impls.some(
        (i) =>
          i.trait === trait && !!i.universal && typeof i.since === "number",
      );
    const deref = impls.find(
      (i) =>
        i.trait === "core::ops::deref::Deref" &&
        i.universal?.length &&
        typeof i.since === "number",
    );
    const named = paths.get(owner);
    if (
      !deref ||
      !named?.length ||
      deref.bindings !== `Target=${deref.universal![0]}` ||
      !every("core::ops::deref::Deref")
    )
      continue;
    const name = owner.split("::").pop()!;
    pointers.set(name, [
      ...(pointers.get(name) ?? []),
      {
        key: owner,
        paths: named,
        mutable: every("core::ops::deref::DerefMut"),
      },
    ]);
  }
  return pointers;
}

/** The standard pointer a written path names where it is written, if one. */
export function standardPointerNamed(
  st: RustResolver,
  path: string,
  receiver: ObjectReceiver,
): StdPointer | undefined {
  const name = path.replace(/^::/, "").split("::").pop()!;
  const found = (stdPointers().get(name) ?? []).filter((pointer) =>
    standardPointer(st, path, pointer.paths, receiver),
  );
  return found.length === 1 ? found[0] : undefined;
}

/**
 * The std trait a bound names where it is written: a prelude trait written
 * bare and not rebound, or a path the library lookup reads as one std trait.
 */
function stdBoundKey(
  st: RustResolver,
  path: string,
  loc: Place,
  scope: string,
): string | undefined {
  const edition = loc.crate.edition;
  if (!path.includes("::") && edition) {
    const prelude = [...preludeTraitKeys(edition)].filter(
      (key) => key.split("::").pop() === path,
    );
    if (prelude.length === 1 && preludeType(st, path, loc, scope))
      return prelude[0];
  }
  const previous = st.libraryLookup;
  st.libraryLookup = true;
  let f: Found;
  try {
    f = find(st, path, loc, scope, "type");
  } finally {
    st.libraryLookup = previous;
  }
  const lib = f.library;
  if (
    !f.complete ||
    f.symbols.length ||
    f.failedFiles?.length ||
    lib?.unit.ecosystem !== "rust-std" ||
    !lib.parts.length
  )
    return undefined;
  const traits = stdPathItems(lib.unit.unit, lib.parts.join("::")).filter(
    (p) => p.kind === "r",
  );
  return traits.length === 1 ? traits[0]!.key : undefined;
}

/** A bound naming a std trait without methods, itself or its supertraits. */
function methodlessBound(
  st: RustResolver,
  path: string,
  loc: Place,
  scope: string,
): boolean {
  const key = stdBoundKey(st, path.replace(/<.*$/, ""), loc, scope);
  return key !== undefined && standardKeyNames(key)?.size === 0;
}

export type ObjectReceiver = {
  /** The written type, its outer reference split off. */
  text: string;
  borrow: string;
  loc: Place;
  scope: string;
};

/** The bounds of a `dyn`/`impl` type and the pointer around it, if any. */
export function objectShape(
  st: RustResolver,
  receiver: ObjectReceiver,
): { bounds: string[]; pointer: string; impl: boolean } | undefined {
  // Whitespace kept (one space): `dyn` and `impl` are keywords only before it.
  let text = receiver.text.replace(/\s+/g, " ").trim();
  let pointer = "";
  const wrapped = /^((?:[\w]+::)*(\w+))<(.*)>$/.exec(text);
  if (wrapped) {
    const [, path, last, inner] = wrapped;
    if (!standardPointerNamed(st, path!, receiver)) return undefined;
    pointer = last!;
    text = inner!.replace(/^\((.*)\)$/, "$1");
  }
  const m = /^(dyn|impl)\s+(.+)$/.exec(text.replace(/^\((.*)\)$/, "$1"));
  if (!m) return undefined;
  // A pointer around `impl Trait` is not this shape (`Box<impl T>` is rare
  // and its own type); `dyn Trait` alone is unsized: always behind one.
  if (m[1] === "impl" && pointer) return undefined;
  const bounds = splitBounds(m[2]!);
  if (!bounds) return undefined;
  return { bounds, pointer, impl: m[1] === "impl" };
}

/** `A + B<X> + 'a + ?Sized` as trait paths; undefined for other syntax. */
function splitBounds(text: string): string[] | undefined {
  const parts: string[] = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === "<" || c === "(") depth++;
    else if (c === ">" || c === ")") depth--;
    else if ((c === "+" && depth === 0) || i === text.length) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const traits = parts.filter((p) => !/^'|^\?/.test(p));
  return traits.length &&
    traits.every((p) => /^(?:[\w]+::)*\w+(?:<.*>)?$/.test(p))
    ? traits
    : undefined;
}

/** A pointer name that is the standard one where it is written. */
export function standardPointer(
  st: RustResolver,
  path: string,
  known: string[],
  receiver: ObjectReceiver,
): boolean {
  const { loc, scope } = receiver;
  if (path.includes("::")) return known.includes(path.replace(/^::/, ""));
  // A prelude type written bare (`Box`): the prelude's, unless rebound.
  // (`preludePath` gives the prelude item's home within `std`.)
  const prelude = preludePath(path, loc.crate.edition, "type");
  if (prelude)
    return (
      known.includes(["std", ...prelude].join("::")) &&
      preludeType(st, path, loc, scope)
    );
  // Otherwise imported by exactly one `use` of the standard path in scope.
  // No checkout type of that name; the import below decides.
  const f = find(st, path, loc, scope, "type");
  if (f.symbols.length || f.failedFiles?.length) return false;
  let found = false;
  let s = scope;
  while (true) {
    for (const l of st.importsInScope.get(`${loc.file}|${s}`) ?? []) {
      if (data(l).glob) return false;
      const name =
        compact(str(data(l).alias)) || l.targetName.split("::").pop();
      if (name !== path) continue;
      if (!known.includes(compact(l.targetName).replace(/^::/, "")))
        return false;
      found = true;
    }
    if (!s || s === loc.local || !s.startsWith(loc.local)) break;
    s = s.includes("::") ? s.slice(0, s.lastIndexOf("::")) : "";
  }
  return found;
}

/**
 * The trait method(s) a call on a trait object or `impl Trait` value reaches,
 * or undefined when the receiver is not that shape or the answer is not
 * proved here (the ordinary lookup then decides, as before).
 */
export function objectMethod(
  st: RustResolver,
  receiver: ObjectReceiver,
  d: Data,
  site: { file: string; scope: string },
): Found | undefined {
  const shape = objectShape(st, receiver);
  if (!shape) return undefined;
  const { loc, scope } = receiver;
  const name = compact(str(d.method));
  const traits = new Set<GraphSymbol>();
  // Supertraits contribute methods, but `dyn Child` is not `dyn Parent`.
  const direct = new Set<GraphSymbol>();
  let unknownBound = false;
  const visit = (path: string, place: Place, at: string, root = false) => {
    const f = find(st, path.replace(/<.*$/, ""), place, at, "type");
    const t = f.symbols[0];
    if (
      !t ||
      !f.complete ||
      f.failedFiles?.length ||
      unique(f.symbols).length !== 1 ||
      t.kind !== "trait" ||
      itemPresence(st, t).length
    ) {
      // A std trait without methods adds none; any other unread bound could.
      if (!methodlessBound(st, path, place, at)) unknownBound = true;
      return;
    }
    if (root) direct.add(t);
    if (traits.has(t)) return;
    traits.add(t);
    const place2 = declarationPlace(st, t);
    if (!place2) {
      unknownBound = true;
      return;
    }
    for (const s of (data(t).supertraits ?? []) as string[])
      visit(s, place2, str(data(t).scope));
  };
  for (const bound of shape.bounds) visit(bound, loc, scope, true);
  if (unknownBound || !traits.size) return undefined;
  const found = unique(
    [...traits].flatMap((t) =>
      scopedMembers(st, t).filter(
        (m) => m.name === name && data(m).receiverKind !== "none",
      ),
    ),
  );
  if (
    !found.length ||
    found.some((m) => itemPresence(st, m).length || st.failedFiles.has(m.file))
  )
    return undefined;
  const arity = data(found[0]!).arity;
  const count = Number(d.argumentCount) + 1;
  if (
    found.length === 1 &&
    typeof arity === "number" &&
    (arity < Number(d.argumentMinimum ?? d.argumentCount) + 1 ||
      Number(data(found[0]!).arityMinimum ?? arity) > count)
  )
    return undefined;
  if (!shape.impl && inherentOnObject(st, direct, name)) return undefined;
  // Held the way the method takes `self`: the first probe step.
  const held = shape.pointer ? "pointer" : receiver.borrow;
  const first = found.every((m) => receiverForm(m) === held);
  if (!first && !laterStepClear(st, name, traits, loc, site)) return undefined;
  return { symbols: found, complete: true };
}

/** An inherent `impl dyn Trait` with a method of this name. */
function inherentOnObject(
  st: RustResolver,
  traits: Set<GraphSymbol>,
  name: string,
): boolean {
  for (const member of st.allMembers.get(name) ?? []) {
    if (data(member).receiverKind === "none") continue;
    const owner = st.memberOwners.get(member.id);
    if (owner?.kind !== "impl" || data(owner).trait) continue;
    // Check the keyword before removing spaces: `dyn Read` and `dynRead` differ.
    const type = str(data(owner).implType)
      .trim()
      .replace(/^\(([\s\S]*)\)$/, "$1");
    if (!/^dyn\b/.test(type)) continue;
    const bounds = splitBounds(type.slice(3));
    const place = declarationPlace(st, owner);
    if (!bounds || !place) return true;
    const scope = str(data(owner).scope);
    for (const bound of bounds) {
      const target = find(st, bound.replace(/<.*$/, ""), place, scope, "type");
      if (!target.complete || target.failedFiles?.length) return true;
      if (target.symbols.some((t) => traits.has(t))) return true;
      if (!target.symbols.length && !methodlessBound(st, bound, place, scope))
        return true;
    }
  }
  return false;
}

/**
 * No candidate can come before the object's method at an earlier probe
 * step: no other checkout trait, standard blanket or reference method,
 * third-party or standard trait in scope offers the name, and no unread
 * code could.
 */
export function laterStepClear(
  st: RustResolver,
  name: string,
  own: Set<GraphSymbol>,
  loc: Place,
  site: { file: string; scope: string },
): boolean {
  const blanket = blanketMethods(),
    prelude = allPreludeTraitMethods();
  if (
    blanket.value.has(name) ||
    blanket.ref.has(name) ||
    prelude.value.has(name) ||
    prelude.ref.has(name) ||
    referenceMethodNames().has(name)
  )
    return false;
  if (st.traitsByMethod.get(name)?.some((trait) => !own.has(trait)))
    return false;
  if (unknownMethods(st, loc.crate.root, name).length) return false;
  if (relevantFailures(st, loc.crate.root).length) return false;
  if (loc.file !== site.file) return false;
  const risk = traitRisk(st, site.scope, loc);
  if (risk.other || risk.glob || risk.standardGlob || risk.names.has(name))
    return false;
  // A standard name in scope that is a trait, with a method of this name.
  for (const trait of risk.standard) {
    const methods = standardTraitMethods(trait);
    if (methods && (methods.value.has(name) || methods.ref.has(name)))
      return false;
  }
  return true;
}

export const symbolsById = (st: RustResolver) =>
  new Map(st.symbols.map((s) => [s.id, s]));

/**
 * A trait impl's method implements the trait's method of its name: once the
 * impl's `implements` link resolves to a checkout trait, each of its methods
 * gets its own `implements` link to the trait's method (derived, so an impl
 * whose trait is not known adds nothing).
 */
export function traitImplMethods(
  st: RustResolver,
  emit: (link: AddedLink) => void,
  links: Iterable<GraphLink> = st.ctx.links,
  byId: ReadonlyMap<string, GraphSymbol> = symbolsById(st),
): void {
  const targets = new Map<string, string>();
  for (const r of st.resolutions)
    if ("targetId" in r && r.targetId) targets.set(r.linkId, r.targetId);
  for (const l of links) {
    if (l.kind !== "implements" || !decided(st, l.file)) continue;
    if (st.retriedImpls.has(l.id)) continue;
    const trait = byId.get(targets.get(l.id) ?? "");
    const impl = byId.get(l.sourceId ?? "");
    if (trait?.kind !== "trait" || impl?.kind !== "impl") continue;
    const declared = scopedMembers(st, trait);
    for (const m of scopedMembers(st, impl)) {
      if (m.kind !== "method") continue;
      const own = declared.filter(
        (t) => t.name === m.name && t.kind === "method",
      );
      if (own.length !== 1) continue;
      emit({
        key: `trait-method:${m.id}`,
        file: m.file,
        sourceId: m.id,
        kind: "implements",
        targetName: `${compact(l.targetName)}::${m.name}`,
        range: m.range,
        targetId: own[0]!.id,
      });
    }
  }
}

/**
 * A call on a trait object or `impl Trait` whose trait is a dependency's:
 * the trait's method as a library target, read from its locked source
 * (library-registry.ts). Only at the first probe step (the method takes
 * `self` the way the value is held), where rustc picks the object's method
 * before any trait in scope; anything else is left as it was.
 */
export function objectLibraryMethod(
  st: RustResolver,
  l: GraphLink,
  d: Data,
): LibraryTarget | undefined {
  if (
    !d.method ||
    d.namespaceUnknown ||
    d.conditionalBinding ||
    d.macroArguments ||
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
    if (loc.uncertain || loc.directoryUnverified) return undefined;
    let receiver: ObjectReceiver | undefined;
    if (str(d.receiverType))
      receiver = {
        text: str(d.receiverType),
        borrow: str(d.receiverBorrow),
        loc,
        scope: str(d.typeScope),
      };
    else if (d.receiverExpr) {
      const t = typing(st, d.receiverExpr as Data, loc, {
        file: l.file,
        scope,
      });
      const o = isGap(st, t) ? t.object : t.future ? undefined : t;
      if (o)
        receiver = {
          text: o.text,
          borrow: o.borrow,
          loc: o.loc,
          scope: o.scope,
        };
    }
    return receiver && libraryObjectTarget(st, receiver, name);
  });
  const first = targets[0];
  return first &&
    targets.every((t) => t?.unit === first.unit && t.symbol === first.symbol)
    ? first
    : undefined;
}

function libraryObjectTarget(
  st: RustResolver,
  receiver: ObjectReceiver,
  name: string,
): LibraryTarget | undefined {
  const shape = objectShape(st, receiver);
  return shape
    ? libraryBoundsTarget(
        st,
        shape.bounds.map((path) => ({ path, scope: receiver.scope })),
        receiver,
        shape.pointer,
        name,
      )
    : undefined;
}

/**
 * The method of the name among std or dependency traits bounding a receiver
 * (a `dyn` object's traits, a type parameter's bounds): these come before
 * any trait merely in scope at the receiver's own probe step. Withheld when
 * a bound is a checkout trait or cannot be read, when two bounds declare the
 * name (E0034), or when the method does not take `self` as the receiver is
 * held.
 */
export function libraryBoundsTarget(
  st: RustResolver,
  bounds: readonly { path: string; scope: string }[],
  receiver: BoundReceiver,
  pointer: string,
  name: string,
): LibraryTarget | undefined {
  let target: LibraryTarget | undefined;
  for (const bound of bounds) {
    const path = bound.path.replace(/<.*$/, "");
    if (find(st, path, receiver.loc, bound.scope, "type").symbols.length)
      return undefined;
    const previous = st.libraryLookup;
    st.libraryLookup = true;
    let f: Found;
    try {
      f = find(st, path, receiver.loc, bound.scope, "type");
    } finally {
      st.libraryLookup = previous;
    }
    const lib = f.library;
    const usable =
      f.complete &&
      !f.symbols.length &&
      !f.failedFiles?.length &&
      !!lib?.parts.length &&
      (lib.unit.ecosystem === "cargo"
        ? !!lib.source
        : lib.unit.ecosystem === "rust-std");
    if (!usable) {
      // A prelude trait written bare (`dyn Iterator`) and not rebound here.
      const edition = receiver.loc.crate.edition;
      const prelude =
        !path.includes("::") && edition
          ? [...preludeTraitKeys(edition)].filter(
              (key) => key.split("::").pop() === path,
            )
          : [];
      if (
        prelude.length === 1 &&
        !f.symbols.length &&
        !f.failedFiles?.length &&
        preludeType(st, path, receiver.loc, bound.scope)
      ) {
        const item = standardKeyMember(prelude[0]!, name);
        if (item === undefined) return undefined;
        if (item === null) continue;
        if (target) return undefined;
        target = stdTarget(st, item, name, receiver, pointer);
        if (!target) return undefined;
        continue;
      }
      if (methodlessBound(st, path, receiver.loc, bound.scope)) continue;
      return undefined;
    }
    // A std trait: its items (and its supertraits') from the std table.
    if (lib.unit.ecosystem === "rust-std") {
      const item = standardTraitMember(lib.unit.unit, lib.parts, name);
      if (item === undefined) return undefined;
      if (item === null) continue;
      if (target) return undefined;
      target = stdTarget(st, item, name, receiver, pointer);
      if (!target) return undefined;
      continue;
    }
    const member = sourceTraitMember(lib.source!, lib.parts, name);
    if (!member) return undefined;
    if (!member.declares) continue;
    // Two bounds with a method of the name is ambiguous (E0034).
    if (target) return undefined;
    if (pointer || !reached(st, name, member.form, receiver)) return undefined;
    target = {
      ...lib.unit,
      symbol: [...lib.parts, name].join("::"),
      evidence: "declaring-owner",
    };
  }
  return target;
}

/** A std trait method at the first probe step, available where it is called. */
/**
 * How a bound's method is reached: at the first step when it takes `self` as
 * the receiver is held; with `site` (a type parameter's call), also at the
 * autoref step when no trait method in scope comes first, the probe std
 * receivers of unknown type use (`inherentReached`).
 */
type BoundReceiver = Pick<ObjectReceiver, "borrow" | "loc"> & {
  site?: { file: string; scope: string };
};

const reached = (
  st: RustResolver,
  name: string,
  form: string,
  receiver: BoundReceiver,
) =>
  form === receiver.borrow ||
  (!!receiver.site &&
    inherentReached(
      st,
      name,
      form,
      receiver.borrow,
      undefined,
      receiver.loc,
      receiver.site,
    ));

function stdTarget(
  st: RustResolver,
  item: StdTraitItem,
  name: string,
  receiver: BoundReceiver,
  pointer: string,
): LibraryTarget | undefined {
  const unit = item.trait.slice(0, item.trait.indexOf("::"));
  const { edition, rustVersionMinor } = receiver.loc.crate;
  if (
    pointer ||
    !reached(st, name, item.receiver, receiver) ||
    !edition ||
    !stableBy(item.since, compilerFloor(edition, rustVersionMinor)) ||
    (unit !== "core" && mayBeNoStd(st, receiver.loc))
  )
    return undefined;
  return {
    ecosystem: "rust-std",
    unit,
    symbol: `${standardHome(unit, item.trait) ?? item.trait}::${name}`,
    evidence: "declaring-owner",
  };
}

/**
 * The same for an impl of a std or dependency trait (`impl Display for X`):
 * once the impl's `implements` link names the trait as a library target,
 * each method of the impl implements the trait's item of its name (rustc
 * rejects an impl method the trait does not declare, E0407).
 */
export function libraryTraitImplMethods(
  st: RustResolver,
  resolutions: readonly LinkResolution[],
  emitLink: (link: AddedLink) => void,
  links: Iterable<GraphLink> = st.ctx.links,
  known?: ReadonlyMap<string, GraphSymbol>,
): void {
  const emit = keyed(emitLink);
  const libraries = new Map<string, LibraryTarget>();
  for (const r of resolutions)
    if ("library" in r && r.library?.symbol) libraries.set(r.linkId, r.library);
  if (!libraries.size) return;
  const byId = known ?? symbolsById(st);
  for (const l of links) {
    const library = libraries.get(l.id);
    if (l.kind !== "implements" || !library || !decided(st, l.file)) continue;
    const impl = byId.get(l.sourceId ?? "");
    if (impl?.kind !== "impl") continue;
    for (const m of scopedMembers(st, impl)) {
      if (m.kind !== "method") continue;
      emit({
        key: `trait-method:${m.id}`,
        file: m.file,
        sourceId: m.id,
        kind: "implements",
        targetName: `${compact(l.targetName).replace(/<.*$/, "")}::${m.name}`,
        range: m.range,
        library: { ...library, symbol: `${library.symbol}::${m.name}` },
      });
    }
  }
}
