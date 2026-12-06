// SPDX-License-Identifier: MIT
/** The steps of expression typing: results, wrappers, fields and locals. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { splitArguments } from "./resolve-arguments.js";
import {
  base,
  compact,
  data,
  identifiers,
  str,
  unique,
  withoutLifetimes,
} from "./resolve-common.js";
import { derefTarget, stdDerefTarget } from "./resolve-field-deref.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence } from "./resolve-lazy.js";
import { expandType } from "./resolve-lookup-path.js";
import { standardPath } from "./resolve-methods.js";
import { visible } from "./resolve-scope-reads.js";
import type { RustResolver } from "./resolve-state.js";
import { preludeType } from "./resolve-trait-risk.js";
import type {
  Data,
  Found,
  Namespace,
  Place,
  Typed,
  Typing,
} from "./resolve-types.js";

export const isGap = (st: RustResolver, t: Typing): t is { gap: string } =>
  "gap" in t;

// A call site's place is a copy of its module place with the link's
// conditions; key it by content so lookups are shared across links.
export const placeId = (st: RustResolver, p: Place) =>
  JSON.stringify([
    p.crate.root,
    p.file,
    p.local,
    p.scope,
    p.directory,
    [...(p.conditions ?? [])].sort(),
  ]);

/** Split one leading reference; a second reference level is not typed. */
export function splitReference(
  st: RustResolver,
  text: string,
): { text: string; borrow: string } | null {
  text = text.trim();
  const m = text.match(
    /^&\s*(?:'[_\p{ID_Start}][_\p{ID_Continue}]*\s*)?(mut\b\s*)?/u,
  );
  if (!m) return { text, borrow: "owned" };
  const rest = text.slice(m[0].length).trim();
  return rest.startsWith("&")
    ? null
    : { text: rest, borrow: m[1] ? "mutable" : "shared" };
}

/** A shape gap; a trait object or `impl Trait` keeps its written type. */
export function shapeTyping(gap: string, object: Typed): Typing {
  return gap === "trait-object" || gap === "impl-trait"
    ? { gap, object }
    : { gap };
}

export function shapeGap(
  st: RustResolver,
  text: string,
  generics: string,
): string | undefined {
  const t = text.trim();
  if (!t) return "unit-return";
  if (/^impl\b/.test(t)) return "impl-trait";
  if (/^dyn\b/.test(t)) return "trait-object";
  if (/^[([*!_]|^fn\b|^unsafe\b|^extern\b/.test(t)) return "aggregate";
  if (generics.split(",").includes(compact(t))) return "generic";
  if (/^Self::|<\s*Self\b|\bSelf::/.test(t)) return "associated-type";
  if (
    /^(?:[\w]+::)*[A-Z]\w*::[A-Z]\w*$/.test(t) &&
    generics.split(",").includes(t.split("::")[0]!)
  )
    return "associated-type";
  return undefined;
}

/**
 * A module-level const or static used as a value: its written type. A
 * static is a place that is mutable only when written `static mut`; a const
 * is a fresh temporary at each use. Associated consts (types that may name
 * `Self` or a parameter) are not typed this way.
 */
export function itemValueOf(st: RustResolver, s: GraphSymbol): Typing {
  const written = str(data(s).valueType);
  const place = declarationPlace(st, s);
  if (!written || st.memberOwners.has(s.id) || itemPresence(st, s).length)
    return { gap: "non-local-value" };
  if (!place) return { gap: "declaration-placement" };
  const ref = splitReference(st, written);
  if (!ref) return { gap: "reference-to-reference" };
  const typed: Typed = {
    text: ref.text,
    loc: place,
    scope: str(data(s).scope),
    generics: "",
    borrow: ref.borrow,
    mutable:
      ref.borrow === "mutable" ||
      (ref.borrow === "owned" &&
        (s.kind === "const" || data(s).staticMutable === true)),
    syntax: "",
  };
  const gap = shapeGap(st, ref.text, "");
  return gap ? shapeTyping(gap, typed) : typed;
}

export function declarationPlace(
  st: RustResolver,
  s: GraphSymbol,
): Place | undefined {
  const places = ownerPlace(st, s.file, str(data(s).scope));
  return places.length === 1 ? places[0] : undefined;
}

/** The written result type of a definite callee. */
export function resultOf(st: RustResolver, s: GraphSymbol): Typing {
  if (st.failedFiles.has(s.file) || itemPresence(st, s).length)
    return { gap: "callee-unverified" };
  const place = declarationPlace(st, s);
  if (!place) return { gap: "declaration-placement" };
  if (s.kind === "struct")
    return data(s).constructorForm === "tuple"
      ? {
          text: s.name,
          loc: place,
          scope: str(data(s).scope),
          generics: "",
          borrow: "owned",
          mutable: true,
          syntax: "",
        }
      : { gap: "callee-kind" };
  if (!["function", "method"].includes(s.kind) || !("returnType" in data(s)))
    return { gap: "callee-kind" };
  let text = str(data(s).returnType);
  const generics = str(data(s).signatureGenerics);
  if (/\bSelf\b/.test(text)) {
    const owner = st.memberOwners.get(s.id);
    if (owner?.kind !== "impl" || !str(data(owner).implType))
      return { gap: "trait-self" };
    if (/\bSelf\s*::/.test(text)) return { gap: "associated-type" };
    text = text.replace(/\bSelf\b/g, str(data(owner).implType));
  }
  const ref = splitReference(st, text);
  if (!ref) return { gap: "reference-to-reference" };
  const typed: Typed = {
    text: ref.text,
    loc: place,
    scope: str(data(s).scope),
    generics,
    borrow: ref.borrow,
    mutable: true,
    syntax: "",
    ...(data(s).async === true ? { future: true } : {}),
  };
  const gap = shapeGap(st, ref.text, generics);
  if (gap)
    return shapeTyping(gap === "generic" ? "generic-return" : gap, typed);
  return typed;
}

/** A written standard `Result<T, E>` or `Option<T>`: its first argument. */
export function standardWrapper(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
): string | undefined {
  const text = withoutLifetimes(raw);
  const m =
    /^((?:::)?(?:std|core)::(?:result|option)::)?(Result|Option)\s*</.exec(
      text,
    );
  if (
    !m ||
    (m[1]
      ? !standardPath(st, text, loc, scope)
      : !preludeType(st, m[2]!, loc, scope))
  )
    return undefined;
  const args = splitArguments(st, text.slice(text.indexOf("<")));
  return args && args.length === (m[2] === "Result" ? 2 : 1)
    ? args[0]!
    : undefined;
}

export function payload(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
  generics: string,
): Typing {
  const ref = splitReference(st, raw);
  if (!ref) return { gap: "reference-to-reference" };
  const typed: Typed = {
    text: ref.text,
    loc,
    scope,
    generics,
    borrow: ref.borrow,
    mutable: true,
    syntax: "",
  };
  const gap = shapeGap(st, ref.text, generics);
  if (gap)
    return shapeTyping(gap === "generic" ? "generic-return" : gap, typed);
  return typed;
}

/**
 * `?` on a standard `Result`/`Option` written directly or through one
 * checkout alias (`type Result<T = ()> = std::result::Result<T, Error>`).
 * An alias argument keeps the scope it is written in.
 */
export function unwrapTry(st: RustResolver, t: Typed): Typing {
  if (t.future || t.borrow !== "owned") return { gap: "try-wrapper" };
  const direct = standardWrapper(st, t.text, t.loc, t.scope);
  if (direct !== undefined)
    return payload(st, direct, t.loc, t.scope, t.generics);
  const text = withoutLifetimes(t.text);
  const found = find(st, text, t.loc, t.scope, "type");
  const alias = found.symbols[0];
  const place = alias && declarationPlace(st, alias);
  if (
    !found.complete ||
    found.failedFiles?.length ||
    found.symbols.length !== 1 ||
    alias?.kind !== "type" ||
    itemPresence(st, alias).length ||
    !place
  )
    return { gap: "try-wrapper" };
  const aliasScope = str(data(alias).scope);
  const first = standardWrapper(
    st,
    str(data(alias).aliasType),
    place,
    aliasScope,
  );
  if (first === undefined) return { gap: "try-wrapper" };
  const defaults = (data(alias).genericDefaults ?? []) as (string | null)[];
  const params = ((data(alias).generics ?? []) as string[])
    .map((p, i) => [p.split("=")[0]!.trim(), defaults[i] ?? null] as const)
    .filter(([p]) => !p.startsWith("'"));
  const args = text.includes("<")
    ? splitArguments(st, text.slice(text.indexOf("<")))
    : [];
  if (!args || args.length > params.length) return { gap: "try-wrapper" };
  const index = params.findIndex(([p]) => p === compact(first));
  if (index >= 0)
    return index < args.length
      ? payload(st, args[index]!, t.loc, t.scope, t.generics)
      : params[index]![1] !== null &&
          // A default that names another parameter (`T = A`) depends on
          // the arguments; it is not read at the alias's own scope.
          !identifiers(params[index]![1]).some((x) =>
            params.some(([p]) => p === x),
          )
        ? payload(st, params[index]![1], place, aliasScope, "")
        : { gap: "try-wrapper" };
  if (identifiers(first).some((x) => params.some(([p]) => p === x)))
    return { gap: "try-wrapper" };
  return payload(st, first, place, aliasScope, "");
}

/** The declared type of a named field of a checkout struct. */
export function fieldOf(
  st: RustResolver,
  t: Typed,
  name: string,
  loc: Place,
  depth = 0,
): Typing {
  if (t.future) return { gap: "future-receiver" };
  const ex = expandType(
    st,
    t.text,
    t.loc,
    t.scope,
    new Set(),
    new Set(t.generics.split(",").filter(Boolean)),
  );
  if (ex.unknown || ex.externalShape) return { gap: "field-owner" };
  const found = find(st, ex.text, ex.loc, ex.scope, "type");
  // A std owner: its `Deref` target when it has no such accessible field.
  if (!found.symbols.length && depth < 4) {
    const target = stdDerefTarget(st, t, name);
    if (!isGap(st, target)) return fieldOf(st, target, name, loc, depth + 1);
  }
  const s = found.symbols[0];
  if (
    !found.complete ||
    found.symbols.length !== 1 ||
    found.failedFiles?.length ||
    s?.kind !== "struct" ||
    itemPresence(st, s).length ||
    !Array.isArray(data(s).fields)
  )
    return { gap: "field-owner" };
  const entry = (data(s).fields as string[][]).find((f) => f[0] === name);
  const place = declarationPlace(st, s);
  if (!place) return { gap: "declaration-placement" };
  // No field of the name the site can access: rustc goes on to the type's
  // `Deref` target.
  if (!entry || !visible(st, entry[2]!, place, loc)) {
    const target = depth < 4 ? derefTarget(st, t, s) : undefined;
    if (target && !isGap(st, target))
      return fieldOf(st, target, name, loc, depth + 1);
    return { gap: entry ? "field-private" : "field-unknown" };
  }
  const ref = splitReference(st, entry[1]!);
  if (!ref) return { gap: "reference-to-reference" };
  const generics = ((data(s).typeGenerics ?? []) as string[]).join(",");
  const scope = str(data(s).scope);
  const typed: Typed = {
    text: ref.text,
    loc: place,
    scope: scope ? `${scope}::${s.name}` : s.name,
    generics,
    borrow: ref.borrow,
    mutable: t.borrow !== "shared" && t.mutable,
    syntax: "",
  };
  const gap = shapeGap(st, ref.text, generics);
  if (gap === "generic") {
    // A field typed by one of the struct's own parameters has the owner's
    // written argument for it, read where the owner is written.
    const params = ((data(s).typeGenerics ?? []) as string[]).filter(
      (g) => !g.startsWith("'"),
    );
    const owner = withoutLifetimes(ex.text);
    const args = owner.includes("<")
      ? splitArguments(st, owner.slice(owner.indexOf("<")))
      : null;
    const index = params.indexOf(compact(ref.text));
    const arg = index >= 0 && args?.length === params.length ? args[index] : "";
    if (!arg) return { gap: "generic-field" };
    const argument: Typed = {
      ...typed,
      text: arg.trim(),
      loc: ex.loc,
      scope: ex.scope,
      generics: t.generics,
    };
    const inner = shapeGap(st, argument.text, argument.generics);
    if (inner)
      return shapeTyping(
        inner === "generic" ? "generic-field" : inner,
        argument,
      );
    return argument;
  }
  if (gap) return shapeTyping(gap, typed);
  return typed;
}

/**
 * C-10: an identifier pattern is a path pattern, not a binding, when the
 * name resolves to a constant, unit struct or unit variant (and rustc rejects
 * a binding that shadows a tuple struct or variant). The binding is
 * proved only when the lookup completes with no such item and no import
 * spelling that could supply one.
 */
export function bindsLocally(
  st: RustResolver,
  l: GraphLink,
  d: Data,
  unread?: (f: Found) => void,
): boolean {
  const name = str((d.localBinding as Data | undefined)?.name);
  if (name === "self") return true;
  // Prelude variants: a path pattern (`None`), or rejected as a shadowing
  // binding (`Some`, `Ok`, `Err`, E0530).
  if (!name || ["None", "Some", "Ok", "Err"].includes(name)) return false;
  const places = ownerPlace(st, l.file, str(d.scope));
  // A `mut`, `ref` or `@` binding cannot be a path pattern (E0530).
  const fresh = (d.localBinding as Data).fresh === true;
  // Typed so that no item a macro could emit makes it a path pattern: the
  // scope's macro opacity is no doubt; written items and failed files are.
  const typed = (d.localBinding as Data).typed === true;
  const opaqueOnly = (f: Found) =>
    !!f.reason &&
    f.reason
      .split(/;\s*/)
      .every((reason) => reason === "opaque-item-may-shadow-name");
  return (
    places.length > 0 &&
    (fresh ||
      places.every((loc) => {
        // Block items are checked by the parser; one lookup per module,
        // or where the name is used when a block import may supply it.
        const f = find(
          st,
          name,
          loc,
          (d.localBinding as Data).blockImports ? str(d.scope) : loc.local,
          "value",
        );
        unread?.(f);
        return (
          (f.complete || (typed && opaqueOnly(f))) &&
          !f.failedFiles?.length &&
          !f.possibleImportNames?.length &&
          !f.symbols.some(
            (s) =>
              s.kind === "const" ||
              s.kind === "static" ||
              // Unit forms are path patterns; tuple forms cannot be shadowed.
              ((s.kind === "struct" || s.kind === "variant") &&
                data(s).constructorForm !== "named"),
          )
        );
      }))
  );
}

/**
 * C-10: a struct literal's name is looked up where struct-like variants are
 * visible too (`use E::V; V { x }` is the variant). It types the receiver
 * only when it names exactly one struct or alias.
 */
export function structLiteralType(
  st: RustResolver,
  name: string,
  loc: Place,
  scope: string,
): boolean {
  const f = find(st, name, loc, scope, "importType");
  return (
    f.complete &&
    !f.failedFiles?.length &&
    unique(f.symbols).length === 1 &&
    (f.symbols[0]!.kind === "struct" || f.symbols[0]!.kind === "type")
  );
}

/**
 * C-10: a receiver type proven to be outside the checkout: a plain path
 * (no projection, `Self` or generic parameter at its head) that names no
 * checkout type, struct-like variant or other item.
 */
export function outsideType(st: RustResolver, t: Typed): boolean {
  const text = withoutLifetimes(t.text);
  if (
    !/^(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*(?:<[\s\S]*>)?$/u.test(
      text,
    ) ||
    /\bSelf\b|\bas\b/.test(text)
  )
    return false;
  const head = base(text).replace(/^::/, "").split("::")[0]!;
  if (t.generics.split(",").includes(head)) return false;
  return (["type", "importType", "value"] as Namespace[]).every((ns) => {
    const f = find(st, text, t.loc, t.scope, ns);
    return f.complete && !f.failedFiles?.length && !f.symbols.length;
  });
}
