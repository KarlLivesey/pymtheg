// SPDX-License-Identifier: MIT
// Whether a type package only adds to a program: no global name of its own is
// there already, and no member it gives an interface, namespace or module is.
// Asked twice: once for all of the library and the installed packages, and of
// each program that takes it, which alone knows what else it holds.
// Asked of the compiler's own symbols, file by file, before they are merged:
// of two declarations it cannot merge, the compiler keeps one and says so
// nowhere here. What cannot be told counts as there.
import ts from "typescript";
import { globalTables } from "./assumption-reach.js";
import { LIB_ROOT } from "./project-paths.js";
import type { ProjectGroup } from "./project.js";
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

/** A type package to add: the name to load it by, and the files it brings
 * along that are not there without it. */
export interface AddedPackage {
  readonly name: string;
  readonly files: readonly string[];
}

const declarations = new WeakMap<ts.SourceFile, Names>();
const namesOf = (file: ts.SourceFile): Names => {
  let known = declarations.get(file);
  if (!known) declarations.set(file, (known = declaredFor(file)));
  return known;
};

/** Whether what some files of a program declare touches what others do. The
 * files are bound. */
function touchesAny(
  program: ts.Program,
  added: readonly Source[],
  there: readonly Source[],
): boolean {
  let touches: ReturnType<typeof comparison> | undefined;
  const names = new Map<string, ts.Symbol[]>();
  for (const file of added)
    for (const [name, symbols] of namesOf(file))
      names.set(name, [...(names.get(name) ?? []), ...symbols]);
  const modules = [...names.keys()].filter((name) => name.startsWith('"'));
  const compare = (one: ts.Symbol, other: ts.Symbol) =>
    (touches ??= comparison(program.getTypeChecker()))(one, other);
  /** What they add to modules found by name, by the file of each. */
  const extended = new Map<string, ts.Symbol[]>();
  for (const { moduleAugmentations = [] } of added)
    for (const name of moduleAugmentations) {
      if (!ts.isStringLiteral(name)) continue;
      const path = resolvedName(program, name);
      const { symbol } = name.parent as unknown as { symbol?: ts.Symbol };
      if (path !== undefined && symbol)
        extended.set(path, [...(extended.get(path) ?? []), symbol]);
    }
  const extendsTouching = (file: ts.SourceFile): boolean => {
    const exports = (file as unknown as { symbol?: ts.Symbol }).symbol?.exports;
    return !!extended.get(file.fileName)?.some((symbol) =>
      [...(symbol.exports ?? [])].some(([name, one]) => {
        const other = exports?.get(name);
        // What it exports from elsewhere may have the name: not told.
        return other
          ? compare(one, other)
          : !exports ||
              exports.has(ts.InternalSymbolName.ExportStar) ||
              exports.has(ts.InternalSymbolName.ExportEquals);
      }),
    );
  };
  return there.some((file) => {
    if (extendsTouching(file)) return true;
    // A module declared by its name goes before one found by it.
    if (
      modules.length &&
      file.imports?.some(
        (name) =>
          names.has(`"${name.text}"`) &&
          resolvedName(program, name) !== undefined,
      )
    )
      return true;
    const others = namesOf(file);
    if (modules.length && [...others.keys()].some(isPattern)) return true;
    return [...others].some(([name, symbols]) =>
      names
        .get(name)
        ?.some((one) => symbols.some((other) => compare(one, other))),
    );
  });
}

/** Whether a file names one that could not be read. */
const incomplete = (program: ts.Program, file: Source): boolean =>
  !!file.imports?.some((name) => {
    const path = resolvedName(program, name);
    return (
      path !== undefined &&
      /\.[cm]?tsx?$/.test(path) &&
      !program.getSourceFile(path)
    );
  });

/** Tells the files of an entry file's own package from those it depends on. */
function packageFiles(entry: string) {
  const folderOf = (path: string) =>
    /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+\//.exec(path)?.[0];
  const folder = folderOf(entry);
  return ({ fileName }: ts.SourceFile) => folderOf(fileName) === folder;
}

/** Packages to add beside installed ones: entry files. */
export interface AddedQuestion {
  readonly installed: readonly string[];
  readonly packages: readonly string[];
}

/**
 * For each question the packages that only add to the library, the installed
 * packages and one another, with the files each brings along.
 */
export function addingPackages(
  host: ts.CompilerHost,
  options: ts.CompilerOptions,
  questions: readonly AddedQuestion[],
): Map<string, readonly string[]>[] {
  const library = `${LIB_ROOT}/${ts.getDefaultLibFileName(options)}`;
  const build = (left: ReadonlySet<string>) =>
    ts.createProgram({
      rootNames: [
        // By name: a file can switch it off for the program.
        library,
        ...new Set(
          questions.flatMap(({ installed, packages }) => [
            ...installed,
            ...packages.filter((entry) => !left.has(entry)),
          ]),
        ),
      ],
      options: { ...options, types: [] },
      host,
    });
  let program = build(new Set());
  // A package that switches the library off takes away what is there.
  const without = new Set(
    questions
      .flatMap(({ packages }) => packages)
      .filter((entry) =>
        loadedFrom(program, [entry]).files.some(
          ({ hasNoDefaultLib, fileName }) =>
            hasNoDefaultLib && !fileName.startsWith(`${LIB_ROOT}/`),
        ),
      ),
  );
  if (without.size) program = build(without);
  // Binds every file, which gives them their symbols.
  program.getTypeChecker();
  const reach = (roots: readonly string[]) =>
    loadedFrom(program, roots).files as readonly Source[];
  return questions.map(({ installed, packages }) => {
    const base = reach([library, ...installed]);
    const inBase = new Set(base);
    const own = new Map(
      packages.map((entry) => [
        entry,
        reach([entry]).filter((file) => !inBase.has(file)),
      ]),
    );
    const adding = packages.filter((entry) => {
      const files = own.get(entry)!;
      const mine = new Set(files);
      const others = packages.flatMap((other) => own.get(other)!);
      const inPackage = files.filter(packageFiles(entry));
      return (
        program.getSourceFile(entry) !== undefined &&
        !files.some((file) => incomplete(program, file)) &&
        !touchesAny(program, files, [
          ...base,
          ...others.filter((file) => !mine.has(file)),
        ]) &&
        // What it depends on can be loaded without it.
        !touchesAny(
          program,
          inPackage,
          files.filter((file) => !inPackage.includes(file)),
        )
      );
    });
    return new Map(
      adding.map((entry) => [
        entry,
        own.get(entry)!.map(({ fileName }) => fileName),
      ]),
    );
  });
}

/**
 * Drops from a project's `types` each package added to it that touches what
 * its program holds beside: `files` of the program. True if it dropped one:
 * the program is then built again.
 */
export function dropTouching(
  project: ProjectGroup,
  program: ts.Program,
  files: readonly ts.SourceFile[] = program.getSourceFiles(),
): boolean {
  if (!project.added?.length) return false;
  const others = files.filter(
    (file) => !program.isSourceFileDefaultLibrary(file),
  );
  const kept = project.added.filter((each) => {
    const own = new Set(each.files);
    const isOwn = ({ fileName }: ts.SourceFile) => own.has(fileName);
    return !touchesAny(
      program,
      others.filter(isOwn),
      others.filter((file) => !isOwn(file)),
    );
  });
  if (kept.length === project.added.length) return false;
  const dropped = new Set(
    project.added
      .filter((each) => !kept.includes(each))
      .map(({ name }) => name),
  );
  project.options.types = project.options.types!.filter(
    (name) => !dropped.has(name),
  );
  project.added = kept;
  return true;
}
