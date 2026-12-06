// SPDX-License-Identifier: MIT
/**
 * A standard trait's associated function called through a checkout type
 * path (`Type::default()`, `Type::from(x)`, `Type::from_str(s)`). With no
 * inherent function of the name, rustc searches the traits in scope that
 * the type implements (E0599 when none is in scope; E0034 for two). When
 * one std trait in scope is the only source of the name:
 * - a trait without parameters (`Default`, `FromStr`) has one impl for the
 *   type (E0119): a written impl is the call, a std derive links the trait
 *   item;
 * - a trait with parameters (`From<T>`) can have several, so the call is
 *   the one written impl whose parameter is the argument's type: coherence
 *   (E0119) keeps any other impl from applying to that pair.
 */
import type { GraphLink, GraphSymbol, LibraryTarget } from "../../types.js";
import { compilerFloor } from "./core-methods.js";
import {
  preludeTraitKeys,
  standardHome,
  standardTraitsNamed,
} from "./library-std.js";
import { implies } from "./resolve-attributes.js";
import {
  compact,
  data,
  lastSegment,
  str,
  withoutLifetimes,
} from "./resolve-common.js";
import { implScopeClear } from "./resolve-impl-bound.js";
import { corePreludeUnavailable, find } from "./resolve-find.js";
import { ownerPlace, sitePlaces } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { expandType, reachable } from "./resolve-lookup-path.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import type { RustResolver } from "./resolve-state.js";
import { mayBeNoStd } from "./resolve-std-probe.js";
import { implementedOutside, traitRisk } from "./resolve-trait-risk.js";
import type { Data, Method, Place } from "./resolve-types.js";
import { scopedMembers, unknownMethods } from "./resolve-members.js";
import { declarationPlace, isGap } from "./resolve-typing-steps.js";
import { typing } from "./resolve-typing.js";
import { rustStdTable, stableBy, stdTraitItems } from "./std-table.js";

/** The language's primitive types; a checkout item of the name shadows one. */
const primitives = new Set(
  "bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64".split(
    " ",
  ),
);

export type StdPathTarget = GraphSymbol | LibraryTarget;

export function stdTraitPathTarget(
  st: RustResolver,
  typePath: string,
  name: string,
  loc: Place,
  scope: string,
  d: Data,
  file: string,
): StdPathTarget | undefined {
  const edition = loc.crate.edition;
  if (
    !edition ||
    loc.uncertain ||
    loc.directoryUnverified ||
    relevantFailures(st, loc.crate.root).length ||
    corePreludeUnavailable(st, loc)
  )
    return undefined;
  const type = checkoutType(st, typePath, loc, scope, str(d.genericBindings));
  if (!type) return undefined;
  const { symbol: t } = type;
  // A macro at the call could write an inherent impl only in the type's own
  // crate (E0116); a trait it brings into scope would be ambiguous (E0034).
  if (
    type.place.crate.root === loc.crate.root &&
    !implScopeClear(st, loc, scope, implNames(st, t))
  )
    return undefined;
  // An inherent function of the name, or a source that could write one.
  const own = st.methodIndex.get(`${t.id}|${name}`) ?? [];
  if (own.some((m) => m.inherent)) return undefined;
  // An impl of a trait the checkout does not declare is kept as unknown
  // (the trait's members are unseen); it can add to `Type` only when its
  // own type may be `Type`.
  if (
    unknownMethods(st, loc.crate.root, name).some(
      (m) => !own.some((o) => o.symbol.id === m.id) && !otherTypeImpl(st, m, t),
    )
  )
    return undefined;
  if (implementedOutside(st, t).unknown) return undefined;
  const site = { file, scope };
  const traits = scopeStdTraits(st, name, loc, site);
  if (!traits) return undefined;
  const candidates = [...traits].filter(
    (k) => stdTraitItems(k, name).length > 0,
  );
  const key = candidates[0];
  const items = key ? stdTraitItems(key, name) : [];
  const item = items[0];
  const arity = Number(d.argumentCount);
  if (
    candidates.length !== 1 ||
    !key ||
    !item ||
    items.length !== 1 ||
    item.receiver !== "none" ||
    item.provided ||
    item.arity !== arity ||
    Number(d.argumentMinimum ?? arity) !== arity
  )
    return undefined;
  const traitName = lastSegment(key);
  // The name must mean this one std trait wherever an impl writes it.
  if (standardTraitsNamed(traitName).length !== 1) return undefined;
  const unit = key.slice(0, key.indexOf("::"));
  const floor = compilerFloor(edition, loc.crate.rustVersionMinor);
  if (!stableBy(item.since, floor) || (mayBeNoStd(st, loc) && unit !== "core"))
    return undefined;
  if (!own.every((m) => writtenImpl(st, m, t, traitName, loc)))
    return undefined;
  // Impls of a generic type may cover only some of its instances.
  if (data(t).typeGeneric && own.length) return undefined;
  const generic = !!rustStdTable().types.get(key)?.generics;
  if (!generic) {
    const derived = derives(st, t, traitName);
    const blanket = (rustStdTable().impls.get("*") ?? []).some(
      (i) => i.trait.replace(/<.*$/, "") === key,
    );
    if (own.length === 1 && !derived && !blanket) return own[0]!.symbol;
    if (!own.length && derived)
      return {
        ecosystem: "rust-std",
        unit,
        symbol: `${standardHome(unit, key) ?? key}::${name}`,
        evidence: "declaring-owner",
      };
    return undefined;
  }
  // A trait with one parameter: the argument's type picks the impl.
  const argument = argumentIdentity(st, d, loc, site);
  if (!argument || argument === `s:${t.id}`) return undefined;
  const matches = own.filter((m) => {
    const impl = st.byLocalKey.get(m.implKey)!;
    const written = withoutLifetimes(str(data(impl).trait)).replace(/\s+/g, "");
    const parameter = /^(?:[\w:]*::)?\w+<(.+)>$/.exec(written)?.[1];
    if (!parameter || /[<>,]/.test(parameter)) return false;
    return (
      typeIdentity(st, parameter, m.declarationPlace, str(data(impl).scope)) ===
      argument
    );
  });
  return matches.length === 1 ? matches[0]!.symbol : undefined;
}

/**
 * The std traits in scope at the call (the edition's preludes and the
 * scope's std imports), or undefined when another trait source could supply
 * an item of the name: a checkout trait, an import the module cannot place,
 * or a std glob. Impls of std traits are checked by the caller.
 */
function scopeStdTraits(
  st: RustResolver,
  name: string,
  loc: Place,
  site: { file: string; scope: string },
): Set<string> | undefined {
  st.checkoutTraitMethodNames ??= new Set(
    st.symbols
      .filter((s) => s.kind === "trait")
      .flatMap((s) => scopedMembers(st, s))
      .map((m) => m.name),
  );
  if (st.checkoutTraitMethodNames.has(name)) return undefined;
  if (loc.file !== site.file || !loc.crate.edition) return undefined;
  const risk = traitRisk(st, site.scope, loc);
  if (risk.other || risk.standardGlob) return undefined;
  const traits = new Set(preludeTraitKeys(loc.crate.edition));
  for (const n of risk.standard)
    for (const k of standardTraitsNamed(n)) traits.add(k);
  for (const trait of traits)
    if (rustStdTable().uncertain.has(`R|${trait}|${name}`)) return undefined;
  return traits;
}

/** The one checkout struct, enum or union a written type path names. */
function checkoutType(
  st: RustResolver,
  typePath: string,
  loc: Place,
  scope: string,
  callerGenerics: string,
): { symbol: GraphSymbol; place: Place } | undefined {
  const ex = expandType(
    st,
    typePath,
    loc,
    scope,
    new Set(),
    new Set(callerGenerics.split(",")),
  );
  if (ex.unknown || ex.externalShape || /^&/.test(ex.text)) return undefined;
  if (withoutLifetimes(ex.text).includes("<")) return undefined;
  const found = find(st, ex.text, ex.loc, ex.scope, "type");
  const t = found.symbols[0];
  if (
    !t ||
    !found.complete ||
    found.failedFiles?.length ||
    found.symbols.length !== 1 ||
    !["struct", "enum", "union"].includes(t.kind) ||
    itemPresence(st, t).length
  )
    return undefined;
  const place = declarationPlace(st, t);
  if (
    !place ||
    !implScopeClear(st, place, str(data(t).scope), implNames(st, t))
  )
    return undefined;
  return { symbol: t, place };
}

/**
 * A written, certain, unconditional impl of the trait of that name with no
 * type parameters of its own, in a crate the call can reach.
 */
function writtenImpl(
  st: RustResolver,
  m: Method,
  t: GraphSymbol,
  traitName: string,
  loc: Place,
): boolean {
  const impl = st.byLocalKey.get(m.implKey);
  const written = withoutLifetimes(str(data(impl ?? {}).trait)).replace(
    /\s+/g,
    "",
  );
  const head = written.replace(/<.*$/, "");
  return (
    !!impl &&
    !m.inherent &&
    !m.declarationPlace.uncertain &&
    !m.declarationPlace.directoryUnverified &&
    selfType(st, impl, m.declarationPlace) === t.id &&
    !m.bounded &&
    !m.generics.some((g) => !g.startsWith("'")) &&
    lastSegment(head) === traitName &&
    (!head.includes("::") || /^(?:::)?(?:std|core|alloc)::/.test(head)) &&
    !find(st, head, m.declarationPlace, str(data(impl).scope), "type").symbols
      .length &&
    reachable(st, loc.crate.root).has(m.ownerRoot) &&
    !itemPresence(st, m.symbol).length &&
    !itemPresence(st, impl).length &&
    m.conditions.every(
      (c) =>
        m.ownerRoot === loc.crate.root && implies(st, loc.conditions ?? [], c),
    )
  );
}

/**
 * The type an impl is written for: a checkout type's symbol id, `other` for
 * a type that is no checkout struct, enum or union (a reference, tuple,
 * array, primitive or library type), or undefined when unknown.
 */
function selfType(
  st: RustResolver,
  impl: GraphSymbol,
  place: Place,
): string | undefined {
  const written = str(data(impl).implType).trim();
  if (!written) return undefined;
  if (/^(?:&|\(|\[|\*|fn\b|dyn\b|impl\b)/.test(written)) return "other";
  // A written head no checkout item answers is a library or primitive type.
  const writtenHead = withoutLifetimes(written)
    .replace(/<[\s\S]*$/, "")
    .trim();
  if (((data(impl).generics ?? []) as string[]).includes(writtenHead))
    return undefined;
  const direct = find(st, writtenHead, place, str(data(impl).scope), "type");
  if (direct.complete && !direct.failedFiles?.length && !direct.symbols.length)
    return "other";
  const ex = expandType(
    st,
    written,
    place,
    str(data(impl).scope),
    new Set(),
    new Set((data(impl).generics ?? []) as string[]),
  );
  if (ex.unknown || ex.externalShape) return undefined;
  if (/^(?:&|\(|\[|\*)/.test(ex.text)) return "other";
  // The type constructor alone decides which type the impl is for.
  const head = withoutLifetimes(ex.text)
    .replace(/<[\s\S]*$/, "")
    .trim();
  const found = find(st, head, ex.loc, ex.scope, "type");
  if (!found.complete || found.failedFiles?.length) return undefined;
  const t = found.symbols[0];
  if (t && found.symbols.length === 1)
    return ["struct", "enum", "union"].includes(t.kind) ? t.id : undefined;
  // Nothing in the checkout has that name here: a library or primitive type.
  if (!found.symbols.length) return "other";
  return undefined;
}

/** A trait impl member whose impl is provably for a type other than `t`. */
function otherTypeImpl(
  st: RustResolver,
  m: GraphSymbol,
  t: GraphSymbol,
): boolean {
  const impl = st.memberOwners.get(m.id);
  if (!impl || impl.kind !== "impl" || !data(impl).trait) return false;
  const places = ownerPlace(st, impl.file, str(data(impl).scope));
  if (!places.length) return unplacedOtherType(st, impl, t);
  if (foreignTraitElsewhere(st, impl, places, t)) return true;
  return places.every((p) => {
    const id = selfType(st, impl, p);
    return !!id && id !== t.id;
  });
}

/**
 * An impl of a trait its crate does not declare must have a self type local
 * to that crate (orphan rule, E0117), so it is no impl for a type declared
 * only in other crates, whatever a macro made its self type.
 */
function foreignTraitElsewhere(
  st: RustResolver,
  impl: GraphSymbol,
  places: readonly Place[],
  t: GraphSymbol,
): boolean {
  const owners = ownerPlace(st, t.file, str(data(t).scope)).map(
    (p) => p.crate.root,
  );
  if (!owners.length || places.some((p) => owners.includes(p.crate.root)))
    return false;
  return places.every((p) => {
    // The trait's name is read with the macros of its scope bounded by
    // their source (the proven mode): a macro there could otherwise write a
    // local trait of the name.
    const previous = st.libraryLookup;
    const mode = st.scopeMode;
    st.libraryLookup = true;
    st.scopeMode = "proven";
    try {
      const trait = find(
        st,
        withoutLifetimes(str(data(impl).trait)).replace(/<[\s\S]*$/, ""),
        p,
        str(data(impl).scope),
        "type",
      );
      // No checkout item: a library or prelude trait, declared elsewhere.
      return (
        trait.complete && !trait.symbols.length && !trait.failedFiles?.length
      );
    } finally {
      st.libraryLookup = previous;
      st.scopeMode = mode;
    }
  });
}

const renamed = new WeakMap<RustResolver, ReadonlySet<string>>();
/**
 * The names an inherent impl of `t` can write: its own, and every import or
 * type alias whose target's last segment is one of these names (a path's
 * last segment is the item it names, so no other alias can mean `t`).
 */
export function implNames(
  st: RustResolver,
  t: GraphSymbol,
): ReadonlySet<string> {
  const names = new Set([t.name]);
  const last = (path: string) =>
    lastSegment(
      withoutLifetimes(path)
        .replace(/<[\s\S]*$/, "")
        .trim(),
    );
  for (let changed = true; changed; ) {
    changed = false;
    const add = (alias: string, target: string) => {
      if (alias && !names.has(alias) && names.has(last(target))) {
        names.add(alias);
        changed = true;
      }
    };
    for (const l of st.ctx.links)
      if (l.kind === "imports") add(str(data(l).alias), l.targetName);
    for (const s of st.symbols)
      if (s.kind === "type") add(s.name, str(data(s).aliasType));
  }
  return names;
}

/**
 * Names that can mean a type other than by its own name: import aliases
 * and type aliases anywhere in the checkout.
 */
function aliasNames(st: RustResolver): ReadonlySet<string> {
  let names = renamed.get(st);
  if (!names) {
    const set = new Set<string>();
    for (const l of st.ctx.links)
      if (l.kind === "imports") {
        const alias = str(data(l).alias);
        if (alias && alias !== lastSegment(l.targetName)) set.add(alias);
      }
    for (const s of st.symbols) if (s.kind === "type") set.add(s.name);
    renamed.set(st, (names = set));
  }
  return names;
}

/**
 * An impl in a file no module declares: its crate is unknown, but its own
 * type can be `t` only if the name it writes can mean `t`: `t`'s own name,
 * `Self`, a parameter, or a name some import or type alias gives.
 */
function unplacedOtherType(
  st: RustResolver,
  impl: GraphSymbol,
  t: GraphSymbol,
): boolean {
  const written = withoutLifetimes(str(data(impl).implType)).trim();
  if (!written) return false;
  if (/^(?:&|\(|\[|\*|fn\b|dyn\b|impl\b)/.test(written)) return true;
  const head = lastSegment(written.replace(/<[\s\S]*$/, "").trim());
  return (
    !!head &&
    head !== t.name &&
    head !== "Self" &&
    !((data(impl).generics ?? []) as string[]).includes(head) &&
    !aliasNames(st).has(head)
  );
}

/** An unconditional std derive of the trait on the type's own attributes. */
function derives(st: RustResolver, t: GraphSymbol, traitName: string): boolean {
  if (!st.standardDerives.has(traitName)) return false;
  return ((data(t).attributes ?? []) as string[]).some((a) => {
    const m = /^#\[\s*derive\s*\(([^()]*)\)\s*\]$/.exec(a.trim());
    return !!m && m[1]!.split(",").some((x) => compact(x) === traitName);
  });
}

/** The type of a call's one argument, as a `typeIdentity` key. */
function argumentIdentity(
  st: RustResolver,
  d: Data,
  loc: Place,
  site: { file: string; scope: string },
): string | undefined {
  const literal = str(d.argumentLiteralType);
  if (literal) return literal === "&str" ? "&p:str" : `p:${literal}`;
  if (!d.argumentExpr) return undefined;
  const t = typing(st, d.argumentExpr as Data, loc, site);
  if (isGap(st, t) || t.future) return undefined;
  const own = typeIdentity(st, t.text, t.loc, t.scope);
  if (!own || t.borrow === "owned") return own;
  if (own.startsWith("&")) return undefined;
  if (t.borrow === "shared") return `&${own}`;
  if (t.borrow === "mutable") return `&mut ${own}`;
  return undefined;
}

/**
 * A key equal for two written types exactly when they are the same type: a
 * checkout type without parameters, a primitive no checkout item shadows, or
 * a reference to one. Anything else is unknown.
 */
function typeIdentity(
  st: RustResolver,
  written: string,
  loc: Place,
  scope: string,
): string | undefined {
  const text = withoutLifetimes(written).replace(/\s+/g, "");
  const ref = /^&(mut)?(.+)$/.exec(text);
  if (ref) {
    const inner = typeIdentity(st, ref[2]!, loc, scope);
    return inner && !inner.startsWith("&")
      ? `&${ref[1] ? "mut " : ""}${inner}`
      : undefined;
  }
  if (
    !/^(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*$/u.test(
      text,
    )
  )
    return undefined;
  const found = find(st, text, loc, scope, "type");
  if (!found.complete || found.failedFiles?.length) return undefined;
  const t = found.symbols[0];
  if (
    t &&
    found.symbols.length === 1 &&
    ["struct", "enum", "union"].includes(t.kind) &&
    !data(t).typeGeneric
  )
    return `s:${t.id}`;
  if (!found.symbols.length && !found.library && primitives.has(text))
    return `p:${text}`;
  return undefined;
}

/** The library answer for a path call (`Type::default()` by derive). */
export function isLibraryTarget(
  target: StdPathTarget | undefined,
): target is LibraryTarget {
  return !!target && "ecosystem" in target;
}

/**
 * A path call's std trait item, when its target is that item rather than a
 * checkout impl (a std derive), the same at every place of the file.
 */
export function stdPathLibrary(
  st: RustResolver,
  l: GraphLink,
  d: Data,
): LibraryTarget | undefined {
  if (d.method || itemPresence(st, l).length) return undefined;
  const written = compact(l.targetName);
  const selfPath = written === "Self" || written.startsWith("Self::");
  const pathSyntax = selfPath
    ? written
    : (str(d.pathSyntax) || l.targetName).replace(/\br#/g, "");
  const split = pathSyntax.lastIndexOf("::");
  if (split < 0) return undefined;
  const typePath = selfPath ? str(d.implType) : pathSyntax.slice(0, split);
  const name = pathSyntax.slice(split + 2).trim();
  const scope = selfPath ? str(d.implScope) : str(d.scope);
  if (!typePath) return undefined;
  const targets = sitePlaces(
    st,
    l.file,
    str(d.scope),
    (d.conditions ?? []) as string[],
  ).map((place) => {
    const loc = {
      ...place,
      conditions: [
        ...(place.conditions ?? []),
        ...((d.conditions ?? []) as string[]),
      ],
    };
    if (loc.conditions.some((c) => c.includes("?"))) return undefined;
    const target = stdTraitPathTarget(
      st,
      typePath.trim(),
      name,
      loc,
      scope,
      d,
      l.file,
    );
    return isLibraryTarget(target) ? target : undefined;
  });
  const first = targets[0];
  return first &&
    targets.every((t) => t?.symbol === first.symbol && t?.unit === first.unit)
    ? first
    : undefined;
}
