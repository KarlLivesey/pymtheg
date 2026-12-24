// SPDX-License-Identifier: MIT
// Whether a type package only adds to a program: no global name of its own is
// there already, and no member it gives an interface, namespace or module is.
// Asked of the compiler's own symbols, file by file, before they are merged:
// of two declarations it cannot merge, the compiler keeps one and says so
// nowhere here. What cannot be told counts as there.
import ts from "typescript";
import { globalTables } from "./assumption-reach.js";
import { loadedFrom, resolvedName } from "./project-view.js";

/** What the parser and the program record on a file. */
type Source = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
};
type Names = ReadonlyMap<string, readonly ts.Symbol[]>;

const COMPUTED = "__computed" as ts.__String;
const isPattern = (name: string) => name.startsWith('"') && name.includes("*");

/** What a file declares for the whole program, each name with its symbols. */
function declaredFor(file: ts.SourceFile): Names {
  const found = new Map<string, ts.Symbol[]>();
  for (const table of globalTables(file))
    for (const [name, symbol] of table ?? []) {
      const text = ts.unescapeLeadingUnderscores(name);
      found.set(text, [...(found.get(text) ?? []), symbol]);
    }
  return found;
}

/** Compares declarations by `checker`. */
function comparison(checker: ts.TypeChecker) {
  const PRIMITIVE =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null;
  /** What tells one written property from another: undefined unless it is a
   * plain one of a primitive type, which leads back to no declaration. */
  const plainProperty = ({ declarations = [] }: ts.Symbol) => {
    const [declaration] = declarations;
    if (
      declarations.length !== 1 ||
      !ts.isPropertySignature(declaration!) ||
      !declaration.type
    )
      return undefined;
    const type = checker.getTypeFromTypeNode(declaration.type);
    const parts = type.isUnion() ? type.types : [type];
    if (parts.some(({ flags }) => !(flags & PRIMITIVE))) return undefined;
    const readonly = !!declaration.modifiers?.some(
      ({ kind }) => kind === ts.SyntaxKind.ReadonlyKeyword,
    );
    return { type, readonly, optional: !!declaration.questionToken };
  };
  /** The compiler demands that a repeated property has one type: nothing read
   * through one of a primitive type can change. */
  const samePlain = (one: ts.Symbol, other: ts.Symbol): boolean => {
    const [a, b] = [plainProperty(one), plainProperty(other)];
    return (
      !!a &&
      !!b &&
      a.type === b.type &&
      a.readonly === b.readonly &&
      a.optional === b.optional
    );
  };
  /** The names an interface has from what it extends; undefined: unknown. */
  function inherited(symbol: ts.Symbol): Set<ts.__String> | undefined {
    const names = new Set<ts.__String>();
    for (const declaration of symbol.declarations ?? []) {
      if (!ts.isInterfaceDeclaration(declaration)) continue;
      for (const { types } of declaration.heritageClauses ?? [])
        for (const written of types) {
          const type = checker.getTypeAtLocation(written);
          if (type.flags & ts.TypeFlags.Any) return undefined;
          for (const { escapedName } of checker.getPropertiesOfType(type))
            names.add(escapedName);
        }
    }
    return names;
  }
  /** The members an interface writes, without its type parameters. */
  const written = (symbol: ts.Symbol) =>
    [...(symbol.members ?? [])].filter(
      ([, { flags }]) => !(flags & ts.SymbolFlags.TypeParameter),
    );
  function interfacesTouch(added: ts.Symbol, there: ts.Symbol): boolean {
    const [own, others] = [written(added), new Map(written(there))];
    if (!own.length && !added.declarations?.some(extendsAny)) return false;
    const [from, to] = [inherited(added), inherited(there)];
    return (
      !from ||
      !to ||
      own.some(([name, member]) => {
        const other = others.get(name);
        return (
          name === COMPUTED ||
          to.has(name) ||
          (!!other && !samePlain(member, other))
        );
      }) ||
      [...from].some((name) => others.has(name) || to.has(name))
    );
  }
  const extendsAny = (node: ts.Declaration) =>
    ts.isInterfaceDeclaration(node) && !!node.heritageClauses?.length;
  /** Whether what one declares under a name touches what another does. */
  return function touches(added: ts.Symbol, there: ts.Symbol): boolean {
    const both = (flags: ts.SymbolFlags) =>
      !!(added.flags & flags) && !!(there.flags & flags);
    if ((added.flags | there.flags) & ts.SymbolFlags.Alias) return true;
    if (both(ts.SymbolFlags.Value)) return true;
    if (both(ts.SymbolFlags.Type)) {
      const kinds = (added.flags | there.flags) & ts.SymbolFlags.Type;
      if (kinds & ~ts.SymbolFlags.Interface) return true;
      if (interfacesTouch(added, there)) return true;
    }
    return (
      both(ts.SymbolFlags.Namespace) &&
      [...(added.exports ?? [])].some(([name, symbol]) => {
        const other = there.exports?.get(name);
        return !!other && touches(symbol, other);
      })
    );
  };
}

/** What asking of some packages found. */
export interface AddedTypes {
  /** The packages, by entry file, that touch what is there for everyone: the
   * library, the installed packages, or another of them. */
  readonly touching: ReadonlySet<string>;
  /** For each further file, the packages that touch what it brings along. */
  readonly beside: ReadonlyMap<string, ReadonlySet<string>>;
  /** The module names the packages declare. */
  readonly modules: ReadonlySet<string>;
  /** The global names the packages declare. */
  readonly names: ReadonlySet<string>;
}

/**
 * Asks of each of `packages` whether it only adds: to the library and the
 * `installed` packages, and to each of `further` files with all it loads. All
 * are entry files.
 */
export function addedTypes(
  host: ts.CompilerHost,
  options: ts.CompilerOptions,
  installed: readonly string[],
  packages: readonly string[],
  further: readonly string[],
): AddedTypes {
  const program = ts.createProgram({
    rootNames: [...installed, ...packages, ...further],
    options: { ...options, types: [] },
    host,
  });
  // Also binds every file, which gives them their symbols.
  const checker = program.getTypeChecker();
  const touches = comparison(checker);
  const declared = new Map<ts.SourceFile, Names>();
  const namesOf = (file: ts.SourceFile) => {
    let known = declared.get(file);
    if (!known) declared.set(file, (known = declaredFor(file)));
    return known;
  };
  const reach = (roots: readonly string[]) => loadedFrom(program, roots).files;
  const base = new Set(reach(installed));
  const own = new Map(
    packages.map((entry) => [
      entry,
      reach([entry]).filter((file) => !base.has(file)) as Source[],
    ]),
  );
  /** Whether a file of a package touches what another file declares. */
  const touchesFile = (added: Source, there: ts.SourceFile): boolean => {
    const others = namesOf(there);
    if (
      added.moduleAugmentations?.some(
        (name) =>
          ts.isStringLiteral(name) &&
          resolvedName(program, name) === there.fileName,
      )
    )
      return true;
    if (!others.size) return false;
    return [...namesOf(added)].some(
      ([name, symbols]) =>
        (name.startsWith('"') && [...others.keys()].some(isPattern)) ||
        others
          .get(name)
          ?.some((other) => symbols.some((symbol) => touches(symbol, other))),
    );
  };
  /** Whether a file names one that could not be read. */
  const incomplete = (file: Source) =>
    !!file.imports?.some((name) => {
      const path = resolvedName(program, name);
      return (
        path !== undefined &&
        /\.[cm]?tsx?$/.test(path) &&
        !program.getSourceFile(path)
      );
    });
  const touchesAny = (entry: string, there: Iterable<ts.SourceFile>) => {
    const files = own.get(entry)!;
    const mine = new Set<ts.SourceFile>(files);
    const others = [...there].filter((file) => !mine.has(file));
    return files.some((file) =>
      others.some((other) => touchesFile(file, other)),
    );
  };
  const touching = new Set(
    packages.filter(
      (entry) =>
        !program.getSourceFile(entry) ||
        own.get(entry)!.some(incomplete) ||
        touchesAny(entry, [
          ...base,
          ...packages.flatMap((other) =>
            other === entry ? [] : own.get(other)!,
          ),
        ]),
    ),
  );
  const left = packages.filter((entry) => !touching.has(entry));
  const beside = new Map(
    further.map((path) => {
      const files = reach([path]).filter((file) => !base.has(file));
      return [
        path,
        new Set(left.filter((entry) => touchesAny(entry, files))),
      ] as const;
    }),
  );
  const all = packages.flatMap((entry) =>
    own.get(entry)!.flatMap((file) => [...namesOf(file).keys()]),
  );
  const quoted = all.filter((name) => name.startsWith('"'));
  return {
    touching,
    beside,
    modules: new Set(quoted.map((name) => name.slice(1, -1))),
    names: new Set(all.filter((name) => !name.startsWith('"'))),
  };
}
