// SPDX-License-Identifier: MIT
/**
 * What a path into a dependency crate denotes, read from the crate's own
 * source (dependency-source.ts). Every cfg alternative counts, so an answer
 * holds in each configuration in which the referencing code builds. A module
 * the walk could not fully read, or a package whose source is absent,
 * answers nothing; a path into the sysroot is answered by the standard
 * library facts.
 */
import type { Binding, ModuleFacts } from "./dependency-facts.js";
import { standardTraitNames } from "./std-trait-methods.js";
import { stdPathItems } from "./std-table.js";
import {
  crateMacroExports,
  crateModule,
  crateSource,
  type DependencyReader,
} from "./dependency-source.js";
import { exportNamespace } from "./library.js";

export type SourceRef = { key: string; reader: DependencyReader };
const procKinds = new Set(["derive", "attribute", "bang"]);
/** One namespace meaning; `proc-*` come from a proc-macro declaration. */
export type ExportAtom =
  | "module"
  | "type"
  | "value"
  | "macro_rules"
  | "std-macro"
  | "proc-bang"
  | "proc-derive"
  | "proc-attribute";
type Place = { key: string; module: string };
type Denotation = {
  atom: ExportAtom | "sysroot";
  place?: Place;
  helpers?: string[];
  /** For `sysroot` and `std-macro`: the standard crate and the path. */
  std?: { unit: string; parts: string[] };
  /** For `macro_rules`: the crate that exports it and its name. */
  origin?: { key: string; name: string };
  /** For a struct, enum or union: where it is declared, by its own name. */
  item?: { place: Place; name: string; params?: number };
  /** For a type alias to a path: where it is declared and its target. */
  alias?: { place: Place; path: string[]; text: string };
  /** For a const or static: where it is declared and its written type. */
  value?: { place: Place; type: string; static: boolean; mutable: boolean };
  /** For a trait: where it is declared and what it declares. */
  trait?: {
    place: Place;
    name?: string;
    methods: string[] | null;
    supers: string[][];
    forms?: Record<string, string>;
  };
};

const MAX_DEPTH = 32;
const sysroot = new Set(["std", "core", "alloc"]);
const join = (module: string, name: string) =>
  module ? `${module}::${name}` : name;

/** A binding's own meanings, following `use` paths. */
function denote(
  reader: DependencyReader,
  place: Place,
  name: string,
  binding: Binding,
  depth: number,
  typeOnly = false,
): Denotation[] | undefined {
  switch (binding.kind) {
    case "module":
      return [
        {
          atom: "module",
          place: { ...place, module: join(place.module, name) },
        },
      ];
    case "type":
      return [
        binding.trait
          ? { atom: "type", trait: { place, name, ...binding.trait } }
          : binding.params !== undefined
            ? { atom: "type", item: { place, name, params: binding.params } }
            : binding.alias
              ? { atom: "type", alias: { place, ...binding.alias } }
              : { atom: "type" },
      ];
    case "value":
      return [
        binding.valueType
          ? {
              atom: "value",
              value: {
                place,
                type: binding.valueType,
                static: binding.static === true,
                mutable: binding.mutable === true,
              },
            }
          : { atom: "value" },
      ];
    case "type-value":
      return [
        binding.params !== undefined
          ? { atom: "type", item: { place, name, params: binding.params } }
          : { atom: "type" },
        { atom: "value" },
      ];
    case "bang":
      return [{ atom: "proc-bang" }];
    case "attribute":
      return [{ atom: "proc-attribute" }];
    case "derive":
      return [{ atom: "proc-derive", helpers: binding.helpers ?? [] }];
    case "use":
      return resolvePath(
        reader,
        place,
        binding.path ?? [],
        depth + 1,
        typeOnly,
      );
  }
}

/** A binding that may name something in the type namespace. */
const typeKinds = new Set(["module", "type", "type-value", "use"]);
const typeAtoms = new Set(["module", "type", "sysroot"]);

/**
 * Every meaning of `name` in a module, or undefined when not all are known.
 * `globs: false` reads only the module's own items and explicit imports.
 */
function lookup(
  reader: DependencyReader,
  place: Place,
  name: string,
  external: boolean,
  depth: number,
  globs = true,
  /** Only the type namespace is asked (a module path, a trait). */
  typeOnly = false,
): Denotation[] | undefined {
  const crate = crateSource(reader, place.key);
  const module = crate && crateModule(crate, place.module);
  if (!crate || !module || module.expanded?.has(name) || depth > MAX_DEPTH)
    return undefined;
  if (module.open && !closedFor(reader, place.key, module, name)) {
    // A macro may add names, but not a second type-namespace binding of a
    // name the module binds by its own item or explicit import (E0428,
    // E0252, E0255), which also shadows any glob in that namespace.
    // An attribute macro on the item itself may rewrite it.
    const bindings = module.names.get(name) ?? [];
    if (!typeOnly || module.failed || bindings.some((b) => b.rewritten))
      return undefined;
    const out: Denotation[] = [];
    for (const binding of bindings) {
      if ((external && !binding.public) || !typeKinds.has(binding.kind))
        continue;
      const meanings = denote(reader, place, name, binding, depth, true);
      if (!meanings) return undefined;
      out.push(...meanings.filter((m) => typeAtoms.has(m.atom)));
    }
    return out.length ? out : undefined;
  }
  // An item of the module shadows any glob in the type namespace (E0428,
  // E0255) and a macro export binds only macros, so a type-only lookup of
  // it reads neither.
  const own = (module.names.get(name) ?? []).some((b) =>
    ["module", "type", "type-value"].includes(b.kind),
  );
  // `#[macro_export]` macros live at the crate root, from any module.
  const macros =
    place.module || (typeOnly && own) ? [] : crateMacroExports(crate);
  if (!macros) return undefined;
  const out: Denotation[] = [];
  for (const binding of module.names.get(name) ?? []) {
    if (external && !binding.public) continue;
    const meanings = denote(reader, place, name, binding, depth, typeOnly);
    if (!meanings) return undefined;
    out.push(...meanings);
  }
  if (macros.includes(name))
    out.push({ atom: "macro_rules", origin: { key: place.key, name } });
  if (!globs || (typeOnly && own)) return out;
  for (const glob of module.globs) {
    if (external && !glob.public) continue;
    const targets = resolvePath(reader, place, glob.path, depth + 1, typeOnly);
    if (!targets) return undefined;
    for (const target of targets) {
      if (target.atom !== "module" || !target.place) return undefined;
      const found = lookup(
        reader,
        target.place,
        name,
        true,
        depth + 1,
        true,
        typeOnly,
      );
      if (!found) return undefined;
      out.push(...found);
    }
  }
  return out;
}

/**
 * Whether a module opened only by its local `macro_rules!` invocations and
 * attributes still settles `name`: those macros bind at item level only
 * identifiers the module's `itemWords` hold, which exclude it, and no
 * attribute there can be a macro, since no proc-macro crate is reachable
 * through the crate's locked dependencies (on stable Rust only those
 * define attribute and derive macros, re-exported or not).
 */
function closedFor(
  reader: DependencyReader,
  key: string,
  module: ModuleFacts,
  name: string,
): boolean {
  return !module.itemWords?.has(name) && macrosBounded(reader, key, module);
}

/** The module is open only by bounded local macros and inert attributes. */
function macrosBounded(
  reader: DependencyReader,
  key: string,
  module: ModuleFacts,
): boolean {
  return (
    !!module.procWordsOnly &&
    !module.itemWordsUnbounded &&
    !module.failed &&
    noProcMacroReachable(reader, key)
  );
}

/**
 * The crate and every package its locked dependencies reach are read, and
 * none is a proc-macro crate.
 */
function noProcMacroReachable(reader: DependencyReader, key: string): boolean {
  const seen = new Set<string>();
  const pending = [key];
  while (pending.length) {
    const next = pending.pop()!;
    if (seen.has(next)) continue;
    seen.add(next);
    const crate = crateSource(reader, next);
    if (!crate || crate.procMacro || reader.sources.partial?.[next])
      return false;
    pending.push(...(reader.sources.links[next]?.values() ?? []));
  }
  return true;
}

/** A standard-library path's meanings, from the standard facts. */
function sysrootMeanings(std: {
  unit: string;
  parts: string[];
}): Denotation[] | undefined {
  if (!std.parts.length) return [{ atom: "sysroot", std }];
  const kind = exportNamespace({
    unit: { ecosystem: "rust-std", unit: std.unit },
    parts: std.parts,
  });
  if (kind === "type") return [{ atom: "type", std }];
  if (kind === "value") return [{ atom: "value" }];
  if (kind === "type-value") return [{ atom: "type" }, { atom: "value" }];
  if (kind === "bang") return [{ atom: "std-macro", std }];
  return undefined;
}

/** What a written path denotes from a module, by the crate's edition. */
function resolvePath(
  reader: DependencyReader,
  from: Place,
  path: readonly string[],
  depth: number,
  typeOnly = false,
): Denotation[] | undefined {
  const crate = crateSource(reader, from.key);
  if (!crate || !path.length || depth > MAX_DEPTH) return undefined;
  const segments = [...path];
  const externCrate = (name: string): Denotation[] | undefined => {
    const key = crate.externs.get(name);
    if (key)
      return crateSource(reader, key)
        ? [{ atom: "module", place: { key, module: "" } }]
        : undefined;
    return sysroot.has(name)
      ? [{ atom: "sysroot", std: { unit: name, parts: [] } }]
      : undefined;
  };
  const head = segments.shift()!;
  let current: Denotation[] | undefined;
  if (head === "::") {
    const name = segments.shift();
    if (!name) return undefined;
    current =
      crate.edition === "2015"
        ? lookup(
            reader,
            { key: from.key, module: "" },
            name,
            false,
            depth,
            true,
            typeOnly,
          )
        : externCrate(name);
  } else if (head === "$extern") {
    const name = segments.shift();
    current = name ? externCrate(name) : undefined;
  } else if (head === "crate")
    current = [{ atom: "module", place: { key: from.key, module: "" } }];
  else if (head === "self") current = [{ atom: "module", place: from }];
  else if (head === "super") {
    let module = from.module;
    segments.unshift(head);
    while (segments[0] === "super") {
      segments.shift();
      if (!module) return undefined;
      module = module.includes("::")
        ? module.slice(0, module.lastIndexOf("::"))
        : "";
    }
    current = [{ atom: "module", place: { key: from.key, module } }];
  } else {
    // 2018 paths start at the current module's own names, else the extern
    // prelude, else its globs; 2015 `use` paths start at the crate root. A
    // compiling crate is not ambiguous between them.
    const start =
      crate.edition === "2015" ? { key: from.key, module: "" } : from;
    const own = lookup(reader, start, head, false, depth, false, typeOnly);
    if (!own) return undefined;
    current = own.length
      ? own
      : (externCrate(head) ??
        lookup(reader, start, head, false, depth, true, typeOnly));
  }
  if (!current) return undefined;
  for (const segment of segments) {
    const [only] = current;
    // A standard module (`core::result`): later segments are looked up in it.
    if (
      current.length === 1 &&
      (only!.atom === "sysroot" ||
        (only!.atom === "type" &&
          !!only!.std &&
          stdPathItems(only!.std.unit, only!.std.parts.join("::")).some(
            (i) => i.kind === "m",
          )))
    ) {
      current = sysrootMeanings({
        unit: only!.std!.unit,
        parts: [...only!.std!.parts, segment],
      });
      if (!current) return undefined;
      continue;
    }
    // A path through a type (an enum variant, an associated item) is not
    // read here.
    if (current.some((meaning) => meaning.atom !== "module" || !meaning.place))
      return undefined;
    const next: Denotation[] = [];
    for (const meaning of current) {
      const place = meaning.place!;
      const found = lookup(
        reader,
        place,
        segment,
        place.key !== from.key,
        depth + 1,
        true,
        typeOnly,
      );
      if (!found) return undefined;
      next.push(...found);
    }
    current = next;
  }
  return current.length ? current : undefined;
}

/** Every meaning of `parts` below the crate root, from outside the crate. */
function meanings(
  ref: SourceRef,
  parts: readonly string[],
  typeOnly = false,
): Denotation[] | undefined {
  let current: Denotation[] = [
    { atom: "module", place: { key: ref.key, module: "" } },
  ];
  for (const segment of parts) {
    if (current.some((meaning) => meaning.atom !== "module" || !meaning.place))
      return undefined;
    const next: Denotation[] = [];
    for (const meaning of current) {
      const found = lookup(
        ref.reader,
        meaning.place!,
        segment,
        true,
        0,
        true,
        typeOnly,
      );
      if (!found) return undefined;
      next.push(...found);
    }
    current = next;
  }
  return current.length ? current : undefined;
}

/**
 * Every meaning of `parts` below the crate root, as code in another crate
 * sees it, or undefined when the source does not settle all of them.
 */
export function sourceMeanings(
  ref: SourceRef,
  parts: readonly string[],
): { atoms: Set<ExportAtom>; helpers: string[] } | undefined {
  const current = parts.length ? meanings(ref, parts) : undefined;
  if (!current || current.some((meaning) => meaning.atom === "sysroot"))
    return undefined;
  return {
    atoms: new Set(current.map((meaning) => meaning.atom as ExportAtom)),
    helpers: [
      ...new Set(current.flatMap((meaning) => meaning.helpers ?? [])),
    ].sort(),
  };
}

export type MacroOrigin =
  | { kind: "rules"; key: string; name: string }
  | { kind: "std"; unit: string; path: string };
/**
 * The `macro_rules!` or standard macros a path names in the macro
 * namespace, or undefined when that is not all it can name there.
 */
export function sourceMacros(
  ref: SourceRef,
  parts: readonly string[],
): MacroOrigin[] | undefined {
  const found = parts.length ? meanings(ref, parts) : undefined;
  const macros = found?.filter(
    (meaning) => !["module", "type", "value"].includes(meaning.atom),
  );
  if (!macros?.length) return undefined;
  const origins: MacroOrigin[] = [];
  for (const meaning of macros)
    if (meaning.atom === "macro_rules" && meaning.origin)
      origins.push({ kind: "rules", ...meaning.origin });
    else if (meaning.atom === "std-macro" && meaning.std)
      origins.push({
        kind: "std",
        unit: meaning.std.unit,
        path: meaning.std.parts.join("::"),
      });
    else return undefined;
  return origins;
}

const traitNameCache = new WeakMap<
  DependencyReader,
  Map<string, Set<string> | null>
>();

/**
 * The method names a third-party path brings into scope as a trait: every
 * associated function of each trait it names and of their supertraits (a
 * standard supertrait's from the std table). Empty when it names no trait;
 * undefined when the source does not settle it.
 */
export function sourceTraitNames(
  ref: SourceRef,
  parts: readonly string[],
): ReadonlySet<string> | undefined {
  let cache = traitNameCache.get(ref.reader);
  if (!cache) {
    cache = new Map<string, Set<string> | null>();
    traitNameCache.set(ref.reader, cache);
  }
  const key = `${ref.key}|${parts.join("::")}`;
  if (cache.has(key)) return cache.get(key) ?? undefined;
  cache.set(key, null);
  const found = parts.length ? meanings(ref, parts, true) : undefined;
  const names = found && traitNames(ref.reader, found, 0);
  cache.set(key, names ?? null);
  return names;
}

function traitNames(
  reader: DependencyReader,
  denotations: readonly Denotation[],
  depth: number,
): Set<string> | undefined {
  const names = new Set<string>();
  for (const d of denotations) {
    if (d.atom !== "type") continue;
    if (d.std) {
      const std = standardTraitNames(d.std.unit, d.std.parts);
      if (!std) return undefined;
      for (const n of std) names.add(n);
      continue;
    }
    if (!d.trait) continue;
    if (!d.trait.methods || depth > MAX_DEPTH) return undefined;
    for (const n of d.trait.methods) names.add(n);
    for (const path of d.trait.supers) {
      const supers = resolvePath(reader, d.trait.place, path, depth + 1, true);
      const inner = supers && traitNames(reader, supers, depth + 1);
      // A supertrait must be a trait; one the source cannot read is unknown.
      if (!inner || !supers.some((x) => x.trait || x.std)) return undefined;
      for (const n of inner) names.add(n);
    }
  }
  return names;
}

/**
 * Whether the one trait a third-party path names declares method `name`
 * itself, and how that method takes `self`; undefined when the source does
 * not settle it, or when a supertrait also has a method of the name.
 */
export function sourceTraitMember(
  ref: SourceRef,
  parts: readonly string[],
  name: string,
): { declares: boolean; form: string } | undefined {
  const found = parts.length ? meanings(ref, parts) : undefined;
  const types = found?.filter((d) => d.atom === "type");
  const t = types?.length === 1 ? types[0]!.trait : undefined;
  if (!t?.methods) return undefined;
  for (const path of t.supers) {
    const supers = resolvePath(ref.reader, t.place, path, 1);
    const inner = supers && traitNames(ref.reader, supers, 1);
    if (!inner || !supers.some((x) => x.trait || x.std) || inner.has(name))
      return undefined;
  }
  return t.methods.includes(name)
    ? { declares: true, form: t.forms?.[name] ?? "unknown" }
    : { declares: false, form: "none" };
}

/** How an inherent method takes `self`, and what its impl must prove. */
export type InherentMethod = {
  form: string;
  /** Its written return type (empty for none) and parameters besides `self`. */
  returns: string;
  arity: number;
  /** The type's name as its crate writes it, which `Self` stands for. */
  owner: string;
  /** A bounded impl: its predicates, its self type's written arguments, and where its paths resolve. */
  proof?: {
    place: Place;
    args: string[];
    bounds: string[][];
    unsized: string[];
  };
};

/**
 * How a dependency type's public inherent method of this name takes `self`,
 * when one impl block written for every instance of the type in its own
 * module declares it. Another inherent method of the name for an
 * overlapping instance is E0592, wherever it is written. A bounded impl
 * carries its predicates, for the caller to prove.
 */
export function sourceInherentMethod(
  ref: SourceRef,
  parts: readonly string[],
  name: string,
): InherentMethod | undefined {
  const method = inherentFunction(ref, parts, name);
  return method && !["none", "unknown"].includes(method.form)
    ? method
    : undefined;
}

/**
 * Whether a dependency type has an associated function of this name that a
 * path names (`itoa::Buffer::new`): one public function of the name in an
 * unbounded inherent impl covering every instance of the type. An inherent
 * item comes before any trait's for a path, so it is the target.
 */
export function sourceAssociatedFunction(
  ref: SourceRef,
  parts: readonly string[],
  name: string,
): InherentMethod | undefined {
  const method = inherentFunction(ref, parts, name);
  return method && !method.proof && method.form !== "unknown"
    ? method
    : undefined;
}

/** The type's one public inherent function of the name, read from source. */
function inherentFunction(
  ref: SourceRef,
  parts: readonly string[],
  name: string,
): InherentMethod | undefined {
  const found = parts.length ? meanings(ref, parts) : undefined;
  const types = found?.filter((d) => d.atom === "type");
  const item = types?.length === 1 ? types[0]!.item : undefined;
  if (!item) return undefined;
  const crate = crateSource(ref.reader, item.place.key);
  const module = crate && crateModule(crate, item.place.module);
  // A macro there cannot add a second inherent method of a name already
  // declared for the type (E0592), and with no attribute macro reachable
  // none rewrites the declared one.
  if (
    !module ||
    module.failed ||
    (module.open && !macrosBounded(ref.reader, item.place.key, module))
  )
    return undefined;
  let method: InherentMethod | undefined;
  for (const impl of module.inherent?.get(item.name) ?? []) {
    if (!impl.methods || impl.hidden.includes(name)) return undefined;
    const declared = impl.methods[name];
    if (declared === undefined) continue;
    if (impl.parameters !== item.params || method) return undefined;
    if (impl.bounded && !impl.predicates) return undefined;
    const signature = impl.signatures?.[name];
    if (!signature) return undefined;
    method = {
      form: declared,
      returns: signature.returns,
      arity: signature.arity,
      owner: item.name,
      ...(impl.bounded
        ? {
            proof: {
              place: item.place,
              args: impl.args,
              ...impl.predicates!,
            },
          }
        : {}),
    };
  }
  return method;
}

/**
 * The standard type a dependency's type alias names (`pub type Result<T, E
 * = Error> = core::result::Result<T, E>`), resolved in the alias's own
 * module, with the alias's written target. Undefined unless the path names
 * one alias whose target is one standard type.
 */
export function sourceAliasStd(
  ref: SourceRef,
  parts: readonly string[],
): { unit: string; parts: string[]; text: string } | undefined {
  const found = parts.length ? meanings(ref, parts) : undefined;
  const types = found?.filter((d) => d.atom === "type");
  const alias = types?.length === 1 ? types[0]!.alias : undefined;
  if (!alias) return undefined;
  const target = resolvePath(ref.reader, alias.place, alias.path, 0)?.filter(
    (d) => d.atom === "type",
  );
  const std = target?.length === 1 ? target[0]!.std : undefined;
  return std?.parts.length
    ? { unit: std.unit, parts: std.parts, text: alias.text }
    : undefined;
}

/**
 * A dependency trait's identity: from a path written in a dependency module
 * (`at`), or from a path below a crate root (`parts`). Undefined unless the
 * path names exactly one trait whose declaration is read.
 */
export function sourceTraitIdentity(
  ref: SourceRef,
  path: { at: Place; written: string } | { parts: readonly string[] },
): string | undefined {
  const found =
    "parts" in path
      ? meanings(ref, path.parts)
      : resolvePath(ref.reader, path.at, splitWrittenPath(path.written), 0);
  const types = found?.filter((d) => d.atom === "type");
  const t = types?.length === 1 ? types[0]!.trait : undefined;
  return t?.name === undefined
    ? undefined
    : `${t.place.key}|${t.place.module}|${t.name}`;
}

/** A written path's segments, as `use` paths are stored (`::` leading). */
function splitWrittenPath(written: string): string[] {
  const path = written.replace(/\s+/g, "");
  const parts = path.replace(/^::/, "").split("::");
  return path.startsWith("::") ? ["::", ...parts] : parts;
}

/**
 * The public names of a third-party module (with its globs), for a glob
 * import; undefined when the module's names are not all known.
 */
export function sourceModuleNames(
  ref: SourceRef,
  parts: readonly string[],
): string[] | undefined {
  const found = parts.length
    ? meanings(ref, parts)
    : [{ atom: "module" as const, place: { key: ref.key, module: "" } }];
  if (found?.length !== 1 || found[0]!.atom !== "module" || !found[0]!.place)
    return undefined;
  const names = new Set<string>();
  const visit = (place: Place, depth: number): boolean => {
    const crate = crateSource(ref.reader, place.key);
    const module = crate && crateModule(crate, place.module);
    if (!crate || !module || module.open || module.expanded || depth > 8)
      return false;
    if (!place.module && crateMacroExports(crate) === undefined) return false;
    for (const [name, bindings] of module.names)
      if (bindings.some((b) => b.public)) names.add(name);
    for (const glob of module.globs) {
      if (!glob.public) continue;
      const targets = resolvePath(ref.reader, place, glob.path, depth + 1);
      if (!targets?.every((t) => t.atom === "module" && t.place)) return false;
      for (const t of targets) if (!visit(t.place!, depth + 1)) return false;
    }
    return true;
  };
  return visit(found[0]!.place, 0) ? [...names].sort() : undefined;
}

/**
 * The proc macros a locked package and its locked dependencies declare, or
 * undefined when one of them is not read. Only a proc-macro crate declares a
 * derive or attribute macro, and it exports nothing else, so one another
 * crate re-exports comes from one of these.
 */
export function sourceProcMacroNames(
  reader: DependencyReader,
  key: string,
  seen = new Set<string>(),
): Set<string> | undefined {
  const names = new Set<string>();
  if (seen.has(key)) return names;
  seen.add(key);
  const crate = crateSource(reader, key);
  if (!crate) return undefined;
  if (crate.procMacro) {
    const root = crateModule(crate, "");
    // A local `macro_rules!` there declares only names its tokens hold, and
    // an attribute or derive macro comes from a proc-macro dependency;
    // anything else could declare more.
    if (
      !root ||
      root.failed ||
      root.procWordsUnbounded ||
      (root.open && !root.procWordsOnly) ||
      (root.attributeOpen && !noProcMacroDependency(reader, key))
    )
      return undefined;
    for (const [name, bindings] of root.names)
      if (bindings.some((b) => procKinds.has(b.kind))) names.add(name);
    for (const word of root.procWords ?? []) names.add(word);
    return names;
  }
  if (reader.sources.partial?.[key]) return undefined;
  for (const dependency of reader.sources.links[key]?.values() ?? []) {
    const found = sourceProcMacroNames(reader, dependency, seen);
    if (!found) return undefined;
    for (const name of found) names.add(name);
  }
  return names;
}

/** Every locked dependency is read and none is a proc-macro crate. */
function noProcMacroDependency(reader: DependencyReader, key: string) {
  if (reader.sources.partial?.[key]) return false;
  for (const dependency of reader.sources.links[key]?.values() ?? []) {
    const crate = crateSource(reader, dependency);
    if (!crate || crate.procMacro) return false;
  }
  return true;
}

/**
 * The written type of the one const or static a dependency path names, and
 * where it is declared (its type's names resolve there).
 */
export function sourceValueType(
  ref: SourceRef,
  parts: readonly string[],
):
  | { type: string; static: boolean; mutable: boolean; place: Place }
  | undefined {
  const values = (parts.length ? meanings(ref, parts) : undefined)?.filter(
    (d) => d.atom === "value",
  );
  const value = values?.length === 1 ? values[0]!.value : undefined;
  return value && { ...value };
}

/**
 * The struct, enum or union without generic parameters that a plain written
 * type path (`rcc::Rcc`) names from a dependency module, by its declaring
 * crate, module and name.
 */
export function sourceTypeItem(
  ref: SourceRef,
  from: Place,
  written: string,
): { key: string; module: string; name: string } | undefined {
  if (
    !/^(?:[_\p{ID_Start}][_\p{ID_Continue}]*::)*[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(
      written,
    )
  )
    return undefined;
  const found = resolvePath(ref.reader, from, written.split("::"), 1, true);
  const types = found?.filter((d) => d.atom === "type");
  const item = types?.length === 1 ? types[0]!.item : undefined;
  return item && item.params === 0
    ? { key: item.place.key, module: item.place.module, name: item.name }
    : undefined;
}
