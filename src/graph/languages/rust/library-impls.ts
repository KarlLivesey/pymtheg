// SPDX-License-Identifier: MIT
/**
 * Which library impl a SCIP symbol names, when only the library's source can
 * say. SCIP writes `impl#[X][Trait]item().` both for a type X and for a type
 * parameter X (`impl<X> Trait for X`). The impl's header in the module the
 * symbol names tells them apart: the source of the locked registry release,
 * verified by its checksum, or of the toolchain's own library. Files are
 * read one at a time, only for owners that are asked about. Without that
 * source, or where a macro that was not read could have written the impl,
 * there is no answer.
 */
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import {
  crateSource,
  readText,
  type DependencyReader,
} from "./dependency-source.js";
import {
  macrosMayDeclare,
  scanLibraryFile,
  type ScannedFile,
  type ScannedModule,
} from "./library-impl-scan.js";
import { preludeDerives } from "./library-std.js";
import { attributeRules } from "./parse-attribute-rules.js";
import type { ParsedSymbol } from "./scip.js";
import { cargoVersion } from "./toolchain-cargo.js";

export type LibraryImpls = {
  reader: DependencyReader;
  sysroot: string;
  /** Scanned files by absolute path; null when one could not be read. */
  files: Map<string, ScannedFile | null>;
  /** Library roots by crate and version; null when the source is unknown. */
  roots: Map<string, string | null>;
  /** Answers by SCIP symbol; null for none. */
  owners: Map<string, string | null>;
  /** Whether a SCIP symbol is an attribute the compiler has built in. */
  builtins: Map<string, boolean>;
};

export const openLibraryImpls = (
  reader: DependencyReader,
  sysroot: string,
): LibraryImpls => ({
  reader,
  sysroot,
  files: new Map(),
  roots: new Map(),
  owners: new Map(),
  builtins: new Map(),
});

/** A module's contents in one cfg alternative, and the file they are in. */
type Place = {
  file: ScannedFile;
  module: ScannedModule;
  /** Its file's folder, and the one its child modules' files are in. */
  folder: string;
  children: string;
  /**
   * Its declaration was not read (a macro wrote it), only the file where
   * Rust looks for it: what the file says counts, what it does not say no.
   */
  assumed?: true;
};

function scanned(from: LibraryImpls, path: string): ScannedFile | undefined {
  let file = from.files.get(path);
  if (file === undefined) {
    const text = readText(
      posix.dirname(path),
      posix.basename(path),
      from.reader.reads,
    );
    file = (text !== undefined && scanLibraryFile(text)) || null;
    from.files.set(path, file);
  }
  return file ?? undefined;
}

/** A crate of the toolchain's library, whose attributes are all built in. */
const standard = (p: ParsedSymbol) =>
  p.version === `https://github.com/rust-lang/rust/library/${p.crate}`;

/** The library root of the crate a symbol names, when its source is known. */
function crateRoot(from: LibraryImpls, p: ParsedSymbol): string | undefined {
  if (standard(p))
    return join(
      from.sysroot,
      "lib/rustlib/src/rust/library",
      p.crate,
      "src/lib.rs",
    );
  // The same release may be locked by several lockfiles: one checksum.
  const entry = `${p.crate}@${cargoVersion(p.version)}\n`;
  const { checksums } = from.reader.sources;
  const keys = Object.keys(checksums).filter((key) => key.startsWith(entry));
  if (!keys.length || new Set(keys.map((key) => checksums[key])).size > 1)
    return undefined;
  const crate = crateSource(from.reader, keys[0]!);
  return crate && join(crate.directory, crate.root);
}

/** Every cfg alternative of a module; undefined when one was not read. */
function placesOf(
  from: LibraryImpls,
  root: string,
  modules: readonly string[],
): Place[] | undefined {
  const top = scanned(from, root);
  if (!top) return undefined;
  const folder = posix.dirname(root);
  let places: Place[] = [
    { file: top, module: top.root, folder, children: folder },
  ];
  for (const name of modules) {
    const next: Place[] = [];
    for (const place of places) {
      const written = place.module.modules.some((found) => found.name === name);
      const declarations: ScannedModule["modules"] = written
        ? place.module.modules
        : [{ name }];
      for (const declared of declarations) {
        if (declared.name !== name) continue;
        const own = join(place.children, name);
        if (declared.inline && declared.path === undefined) {
          next.push({ ...place, module: declared.inline, children: own });
          continue;
        }
        const inFile = place.module === place.file.root;
        if (declared.inline || declared.path === null) return undefined;
        if (declared.path !== undefined && !inFile) return undefined;
        const candidates = (
          declared.path === undefined
            ? [`${own}.rs`, join(own, "mod.rs")]
            : [join(place.folder, declared.path)]
        ).filter((path) => existsSync(path));
        const file =
          candidates.length === 1 ? scanned(from, candidates[0]!) : undefined;
        if (!file) return undefined;
        const folder = posix.dirname(candidates[0]!);
        next.push({
          file,
          module: file.root,
          folder,
          children: declared.path === undefined ? own : folder,
          ...(place.assumed || !written ? { assumed: true as const } : {}),
        });
      }
    }
    places = next;
  }
  return places;
}

/** Whether every place a path's module can be in holds such an item. */
function everyPlace(
  from: LibraryImpls,
  p: ParsedSymbol,
  holds: (module: ScannedModule, name: string) => boolean,
): boolean {
  const root = crateRoot(from, p);
  const places = root && placesOf(from, root, p.path.slice(0, -1));
  return (
    !!places &&
    places.length > 0 &&
    places.every(({ module }) => holds(module, p.path.at(-1)!))
  );
}

/** Whether a library's source writes a struct, enum or union of that path. */
export const libraryStruct = (from: LibraryImpls, p: ParsedSymbol): boolean =>
  p.kinds.at(-1) === "type" &&
  everyPlace(from, p, ({ types }, name) => types.has(name));

/** Whether the toolchain's library declares this attribute as a compiler built-in. */
export function compilerBuiltin(
  from: LibraryImpls,
  symbol: string,
  p: ParsedSymbol,
): boolean {
  let builtin = from.builtins.get(symbol);
  if (builtin === undefined) {
    builtin =
      standard(p) &&
      p.kinds.at(-1) === "meta" &&
      everyPlace(from, p, ({ builtins }, name) => builtins.has(name));
    from.builtins.set(symbol, builtin);
  }
  return builtin;
}

const head = (path: string) =>
  path.replace(/<.*$/s, "").replace(/^.*::/s, "").replace(/^r#/, "");

/**
 * The library path of a trait impl's item whose self type SCIP writes as a
 * plain name: `<module::Type as Trait>::item` for a type, and
 * `module::<T as Trait<…>>::item` for the impl of a type parameter.
 */
export function implOwner(
  from: LibraryImpls,
  symbol: string,
  p: ParsedSymbol,
): string | undefined {
  let owner = from.owners.get(symbol);
  if (owner === undefined) {
    owner = readOwner(from, p) ?? null;
    from.owners.set(symbol, owner);
  }
  return owner ?? undefined;
}

function readOwner(from: LibraryImpls, p: ParsedSymbol): string | undefined {
  const at = p.kinds.findIndex((kind) => kind !== "namespace");
  const [impl, self = "", trait = "", item = ""] = p.path.slice(at);
  if (
    !p.descriptorsComplete ||
    impl !== "impl" ||
    p.kinds.slice(at, at + 3).join(" ") !== "type typeparam typeparam" ||
    p.path.length !== at + 4 ||
    !/^[A-Za-z_]\w*(?:::\w+)*(?:<.*>)?$/s.test(self)
  )
    return undefined;
  const modules = p.path.slice(0, at);
  const crate = `${p.crate} ${p.version}`;
  let root = from.roots.get(crate);
  if (root === undefined)
    from.roots.set(crate, (root = crateRoot(from, p) ?? null));
  const places = root && placesOf(from, root, modules);
  if (!places) return undefined;
  const has = (list: string[] | null, name: string) =>
    !list || list.includes(name);
  // `T`, or the `T` of an associated type `T::Item`.
  const first = /^\w+/.exec(self)![0];
  const impls = places
    .flatMap(({ module }) => module.impls)
    .filter((found) => has(found.items, item));
  const ofTrait = impls.filter(
    (found) =>
      head(found.trait) === head(trait) && head(found.self) === head(self),
  );
  const generic = ofTrait.filter((found) => has(found.parameters, first));
  const type = `<${[...modules, head(self)].join("::")} as ${head(trait)}>::${item}`;
  if (
    generic.length < ofTrait.length ||
    places.some(({ module }) =>
      module.derives.some(
        (derive) => derive.type === head(self) && derive.trait === head(trait),
      ),
    )
  )
    return generic.length ? undefined : type;
  const unread = places.some(
    ({ file, module, assumed }) =>
      assumed || macrosMayDeclare(file, module, first),
  );
  // No impl here can have a type parameter of that name (an alias or a
  // macro wrote the self type), so it is a type.
  if (
    !unread &&
    !impls.some((found) => has(found.parameters, first)) &&
    (standard(p) || !places.some(({ module }) => foreignMacro(module)))
  )
    return type;
  if (self !== first) return undefined;
  const same = generic.filter((found) => found.trait === spelled(trait));
  const [only] = same.length ? same : unread ? [] : generic;
  return (same.length || generic.length) === 1 && only?.parameters
    ? `${[...modules, `<${self} as ${trait}>`].join("::")}::${item}`
    : undefined;
}

/** Whether an attribute or derive in a module may be a crate's own macro. */
const foreignMacro = (module: ScannedModule) =>
  [...module.attributes].some(
    (name) =>
      !attributeRules.has(name.split("::")[0]!) && !preludeDerives.has(name),
  );

/** A trait as SCIP writes it, spelled as `TraitImpl.trait` is. */
const spelled = (trait: string) =>
  trait.replace(/'\w+\s*,?/g, "").replace(/\s+/g, "");
