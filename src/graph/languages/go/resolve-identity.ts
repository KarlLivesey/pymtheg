// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import type { TypeTerm } from "./model.js";
import {
  exported,
  type InterfaceMethod,
  isTypeSymbol,
  MAX_DEPTH,
  type Pkg,
  unique,
} from "./resolver-types.js";
import {
  identical,
  type Identity,
  ownTypeParameters,
  PREDECLARED_ALIASES,
  UNKNOWN_IDENTITY,
} from "./type-identity.js";
import { push2 } from "./resolve-index.js";
import {
  accessible,
  lossy,
  packageDecl,
  pkgOf,
  testShadowed,
  visible,
} from "./resolve-scope.js";
import { embedded, selectName, viewOf } from "./resolve-select.js";
import type { GoResolver } from "./resolve.js";

/** Interface methods named `name` through interface embedding (cycle-safe by path). */
export function interfaceMember(
  r: GoResolver,

  ifaces: GraphSymbol[],
  name: string,
  from: string | undefined,
  access: string | undefined,
  path: string[] = [],
  skipExternal = false,
): { syms: GraphSymbol[]; unknown: boolean } {
  const syms: GraphSymbol[] = [];
  let unknown = false;
  for (const iface of ifaces) {
    if (path.includes(iface.id)) continue;
    const pkg = pkgOf(r, iface);
    if (!pkg) continue;
    syms.push(
      ...(
        r.members.get(`${pkg.key}\u0000${iface.name}\u0000${name}`) ?? []
      ).filter(
        (symbol) => visible(r, symbol, from) && accessible(r, symbol, access),
      ),
    );
    for (const item of embedded(r, iface)) {
      if (item.value.kind !== "project") {
        if (
          !(
            item.value.kind === "external" &&
            !item.value.shadowable &&
            skipExternal
          )
        )
          unknown = true;
        continue;
      }
      const views = item.value.syms.map((symbol) => viewOf(r, symbol));
      if (!views.every((view) => view.iface)) {
        unknown = true;
        continue;
      }
      const inner = interfaceMember(
        r,
        unique(views.flatMap((view) => view.iface!)),
        name,
        from,
        access,
        [...path, iface.id],
        skipExternal,
      );
      syms.push(...inner.syms);
      unknown ||= inner.unknown;
    }
  }
  return { syms: unique(syms), unknown };
}

// ---- interfaces --------------------------------------------------------

/**
 * Go type identity (spec, "Type identity"), in one canonical form used by every
 * comparison of types or signatures. A written `TypeTerm` is bound to
 * declarations: a named type becomes its declaring package and name (an alias
 * becomes its target), an unexported field or method name is qualified by its
 * package, an embedded interface becomes its methods. Whatever cannot be bound
 * exactly is `u`, which `identical` never treats as equal or as different.
 */
export function identityOf(
  r: GoResolver,

  term: TypeTerm | undefined,
  file: string,
  depth = 0,
): Identity {
  if (!term || depth > MAX_DEPTH) return UNKNOWN_IDENTITY;
  const next = (item: TypeTerm) => identityOf(r, item, file, depth + 1);
  const info = r.files.get(file);
  const own = info?.pkg ? pkgIdentity(r, info.pkg) : undefined;
  // Unexported names are distinct per package.
  const qualify = (name: string) =>
    exported(name) ? name : own === undefined ? undefined : `${own}.${name}`;
  switch (term.k) {
    case "n":
      return namedIdentity(r, term, file, depth);
    case "l":
      return own === undefined
        ? UNKNOWN_IDENTITY
        : { k: "n", id: `${own}.local:${term.s}`, a: [] };
    case "ptr":
    case "sl":
      return { k: term.k, e: next(term.e) };
    case "ar":
      return { k: "ar", len: term.len, e: next(term.e) };
    case "map":
      return { k: "map", key: next(term.key), e: next(term.e) };
    case "ch":
      return { k: "ch", d: term.d, e: next(term.e) };
    case "fn":
      return {
        k: "fn",
        p: term.p.map(next),
        r: term.r.map(next),
        v: !!term.v,
      };
    case "st": {
      const fields: Extract<Identity, { k: "st" }>["f"] = [];
      for (const field of term.f) {
        const name = qualify(field.n);
        if (name === undefined) return UNKNOWN_IDENTITY;
        fields.push({ n: name, x: !!field.x, t: next(field.t), g: field.g });
      }
      return { k: "st", f: fields };
    }
    case "if": {
      const methods = new Map<string, Identity>();
      const add = (key: string, sig: Identity): boolean => {
        const existing = methods.get(key);
        if (existing && identical(existing, sig) !== true) return false;
        methods.set(key, sig);
        return true;
      };
      for (const method of term.m) {
        const name = qualify(method.n);
        if (name === undefined || !add(name, next(method.s)))
          return UNKNOWN_IDENTITY;
      }
      for (const embed of term.e) {
        const inner = embeddedMethods(r, embed, file, depth + 1);
        if (!inner) return UNKNOWN_IDENTITY;
        for (const [key, sig] of inner)
          if (!add(key, sig)) return UNKNOWN_IDENTITY;
      }
      return {
        k: "if",
        m: [...methods].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      };
    }
    default:
      return UNKNOWN_IDENTITY;
  }
}

/**
 * The methods an embedded interface element contributes: an interface literal,
 * or a named project interface (its method set), keyed like `identity`.
 */
export function embeddedMethods(
  r: GoResolver,

  term: TypeTerm,
  file: string,
  depth: number,
): [string, Identity][] | undefined {
  if (term.k === "if") {
    const inner = identityOf(r, term, file, depth);
    return inner.k === "if" ? inner.m : undefined;
  }
  if (term.k !== "n") return undefined;
  const symbol = namedDeclaration(r, term, file);
  if (!symbol) return undefined;
  const view = viewOf(r, symbol);
  if (!view.iface || view.iface.length !== 1) return undefined;
  const methods = interfaceMethods(r, view.iface[0]!);
  if (!methods) return undefined;
  const out: [string, Identity][] = [];
  for (const method of methods.values()) {
    const pkg =
      method.access === undefined ? undefined : r.pkgs.get(method.access);
    if (method.access !== undefined && !pkg) return undefined;
    out.push([
      pkg ? `${pkgIdentity(r, pkg)}.${method.name}` : method.name,
      method.sig,
    ]);
  }
  return out;
}

/**
 * The one project declaration a written type name denotes in `file`, by Go's
 * scope rules (package block, then imports and dot-imports); undefined when it
 * is not exactly one intact project type, or a lossy package may hide another.
 */
export function namedDeclaration(
  r: GoResolver,

  term: Extract<TypeTerm, { k: "n" }>,
  file: string,
): GraphSymbol | undefined {
  const info = r.files.get(file);
  if (!info) return undefined;
  const one = (syms: GraphSymbol[]) => {
    const types = unique(syms.filter(isTypeSymbol));
    return types.length === 1 ? types[0] : undefined;
  };
  if (term.q !== undefined) {
    const entry = info.imports.get(term.q);
    if (!entry || !exported(term.n)) return undefined;
    return one(entry.pkgs.flatMap((pkg) => packageDecl(r, pkg, term.n, file)));
  }
  if (info.pkg) {
    const own = packageDecl(r, info.pkg, term.n, file);
    if (own.length) return one(own);
  }
  if (lossy(r, info.pkg) || term.p) return undefined;
  const dotted: GraphSymbol[] = [];
  for (const dot of info.dots) {
    if (!dot.pkgs.length) return undefined;
    for (const pkg of dot.pkgs)
      if (exported(term.n)) dotted.push(...packageDecl(r, pkg, term.n, file));
  }
  return one(dotted);
}

/**
 * The identity of a named type declared more than once in one package: build
 * alternatives, since Go allows one declaration of a name per build. When
 * every one is a defined type (an alias may name anything), the type is
 * `<package>.<name>` in whichever build compiles. Undefined otherwise.
 */
function variantIdentity(
  r: GoResolver,
  term: Extract<TypeTerm, { k: "n" }>,
  file: string,
): string | undefined {
  const info = r.files.get(file);
  if (!info) return undefined;
  let found: GraphSymbol[];
  if (term.q !== undefined) {
    const entry = info.imports.get(term.q);
    if (!entry || !exported(term.n)) return undefined;
    found = entry.pkgs.flatMap((pkg) => packageDecl(r, pkg, term.n, file));
  } else found = info.pkg ? packageDecl(r, info.pkg, term.n, file) : [];
  const types = unique(found.filter(isTypeSymbol));
  const keys = unique(types.map((symbol) => pkgOf(r, symbol)?.key));
  const pkg = types[0] && pkgOf(r, types[0]);
  if (
    types.length < 2 ||
    types.length !== found.length ||
    keys.length !== 1 ||
    !pkg ||
    lossy(r, pkg) ||
    types.some((symbol) => symbol.kind === "alias")
  )
    return undefined;
  return `${pkgIdentity(r, pkg)}.${term.n}`;
}

/** A named type's identity: its declaration, never its spelling. */
export function namedIdentity(
  r: GoResolver,

  term: Extract<TypeTerm, { k: "n" }>,
  file: string,
  depth: number,
): Identity {
  const info = r.files.get(file);
  if (!info) return UNKNOWN_IDENTITY;
  const args = (term.a ?? []).map((item) =>
    identityOf(r, item, file, depth + 1),
  );
  if (term.q !== undefined) {
    const entry = info.imports.get(term.q);
    if (entry && !entry.pkgs.length && !entry.failed && exported(term.n))
      // Outside the project: its path and name. It may be an alias of
      // anything, so a different external name is never proven different.
      return { k: "n", id: `${entry.path}.${term.n}`, a: args, ext: true };
  }
  const symbol = namedDeclaration(r, term, file);
  if (!symbol) {
    const id = variantIdentity(r, term, file);
    if (id) return { k: "n", id, a: args };
  }
  if (symbol) {
    const pkg = pkgOf(r, symbol)!;
    if (symbol.kind !== "alias")
      return {
        k: "n",
        id: `${pkgIdentity(r, pkg)}.${symbol.name}`,
        a: args,
      };
    // An alias is its target, compared as the full term it was written as.
    // A cycle (`type A = B; type B = A`, `type int = int`) is unknown.
    const target = (symbol.data as { target?: TypeTerm } | undefined)?.target;
    if (!target || term.a?.length || r.aliasesFollowed.has(symbol.id))
      return UNKNOWN_IDENTITY;
    r.aliasesFollowed.add(symbol.id);
    try {
      return identityOf(r, target, symbol.file, depth + 1);
    } finally {
      r.aliasesFollowed.delete(symbol.id);
    }
  }
  // A predeclared type: unless declared in the package (then `symbol` above,
  // or not exactly one) or a lossy package may hide such a declaration.
  if (
    term.q === undefined &&
    term.p &&
    !args.length &&
    !lossy(r, info.pkg) &&
    !testShadowed(r, info, term.n) &&
    !(info.pkg && packageDecl(r, info.pkg, term.n, file).length)
  ) {
    if (term.n === "any") return { k: "if", m: [] };
    return { k: "n", id: PREDECLARED_ALIASES[term.n] ?? term.n, a: [] };
  }
  return UNKNOWN_IDENTITY;
}

export function pkgIdentity(r: GoResolver, pkg: Pkg): string {
  return pkg.importPath ?? `dir:${pkg.directory}:${pkg.name}`;
}

/**
 * Method set of an interface, keyed by method identity (an unexported name is
 * qualified by its declaring package), or undefined when not fully known.
 * Identical methods inherited along several embedding paths merge (Go's rule
 * for interfaces); the same identity with different signatures is an error.
 */
export function interfaceMethods(
  r: GoResolver,

  iface: GraphSymbol,
  path = new Set<string>(),
): Map<string, InterfaceMethod> | undefined {
  const data = (iface.data ?? {}) as {
    constraint?: boolean;
    generic?: boolean;
  };
  if (data.constraint || data.generic || path.has(iface.id)) return undefined;
  const pkg = pkgOf(r, iface);
  if (!pkg) return undefined;
  path.add(iface.id);
  try {
    const set = new Map<string, InterfaceMethod>();
    // The crude structural method set (no-toolchain fallback): methods
    // inherited along several paths merge by name, without any identity proof
    // (identity only annotates). The first declaration found is kept, unless
    // the two are provably different (`interface{ I; X }` with `M()` and
    // `M() int`, which Go rejects): then the set is not known, whatever the
    // order the declarations were met in.
    const add = (method: InterfaceMethod): boolean => {
      const existing = set.get(method.key);
      if (!existing) set.set(method.key, method);
      else if (identical(existing.sig, method.sig) === false) return false;
      return true;
    };
    for (const symbol of ownMethods(r, iface)) {
      const sig = (symbol.data as { sig?: TypeTerm } | undefined)?.sig;
      if (sig === undefined) return undefined;
      const access = exported(symbol.name) ? undefined : pkg.key;
      if (
        !add({
          key:
            access === undefined
              ? symbol.name
              : `${symbol.name}\u0000${access}`,
          name: symbol.name,
          sig: identityOf(r, sig, symbol.file),
          access,
        })
      )
        return undefined;
    }
    for (const item of embedded(r, iface)) {
      if (item.value.kind !== "project" || item.value.syms.length !== 1)
        return undefined;
      const view = viewOf(r, item.value.syms[0]!);
      if (!view.iface || view.iface.length !== 1) return undefined;
      const inner = view.iface[0]!;
      const methods = interfaceMethods(r, inner, path);
      if (!methods) return undefined;
      for (const method of methods.values()) if (!add(method)) return undefined;
    }
    return set;
  } finally {
    path.delete(iface.id);
  }
}

export function ownMethods(r: GoResolver, iface: GraphSymbol): GraphSymbol[] {
  if (!r.ownMethodsIndex) {
    r.ownMethodsIndex = new Map();
    for (const symbol of r.symbolsById.values()) {
      const data = (symbol.data ?? {}) as {
        owner?: string;
        interface?: boolean;
      };
      if (symbol.kind === "method" && data.interface && data.owner)
        push2(r.ownMethodsIndex, `${symbol.file}\u0000${data.owner}`, symbol);
    }
  }
  return r.ownMethodsIndex.get(`${iface.file}\u0000${iface.name}`) ?? [];
}

/**
 * Whether `type` (value and pointer method sets) has `name` with signature `sig`,
 * per the selector rule: unique, a method, and for the value set either a value
 * receiver or reached through an embedded pointer.
 */
export function hasMethod(
  r: GoResolver,

  type: GraphSymbol,
  name: string,
  sig: Identity,
  access: string | undefined,
): {
  value: boolean;
  pointer: boolean;
  unknown?: true;
  identity?: boolean | undefined;
} {
  const found = selectName(r, [type], name, undefined, access);
  // An external embedded type, or a failed file, could supply (or shadow) it:
  // not refuted.
  if (found.kind === "unknown" || found.kind === "failed")
    return { value: false, pointer: false, unknown: true };
  // By the selector rule (structure, not type identity): no method of that
  // name, or a field of that name, refutes it.
  if (found.kind !== "found") return { value: false, pointer: false };
  const methods = found.syms;
  // The crude, over-inclusive test (no-toolchain fallback, W2-B.md): the same
  // number of parameters (unless either is variadic) and of results, where
  // both are known. Type identity only annotates; "different" never refutes.
  // Several declarations (build variants): refuted only when EVERY one fails;
  // one that passes keeps the type in.
  let identity: boolean | undefined = true;
  let passes = 0;
  for (const method of methods) {
    if (method.kind !== "method") continue;
    // A method with its own type parameters (Go 1.27) is never in a method
    // set that satisfies an interface: interface methods cannot have type
    // parameters, so Go reports "wrong type for method".
    if (ownTypeParameters(method)) continue;
    const term = (method.data as { sig?: TypeTerm } | undefined)?.sig;
    if (term?.k === "fn" && sig.k === "fn") {
      if (term.r.length !== sig.r.length) continue;
      if (!term.v && !sig.v && term.p.length !== sig.p.length) continue;
    }
    passes++;
    const same = identical(identityOf(r, term, method.file), sig);
    if (same === false) identity = false;
    else if (same === undefined && identity !== false) identity = undefined;
  }
  if (!passes) return { value: false, pointer: false };
  const needsPointer = methods.some((method) => {
    const data = (method.data ?? {}) as {
      pointer?: boolean;
      interface?: boolean;
    };
    return !data.interface && !!data.pointer;
  });
  return { value: !needsPointer || found.pointer, pointer: true, identity };
}
