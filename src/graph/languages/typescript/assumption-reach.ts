// SPDX-License-Identifier: MIT
// Which links rest on an assumption: an unbuilt workspace entry read as the
// compiler's emit (C-25, C-46), or a free `require` or `module` in an ES
// module read as a bundler's loader. Decided from the import table of the
// project's one program: a file that reaches an assumed import can get its
// types from there, so its answers are labelled, except those its names
// alone settle by a route without the assumption.
import ts from "typescript";
import {
  statedEntryAssumption,
  unbuiltEntryAssumption,
} from "./entry-build.js";
import {
  type Extraction,
  type ExtractionState,
  LIMIT,
  type Targets,
} from "./extract-context.js";
import type { ProjectGroup, ProjectModel } from "./project.js";
import {
  fromVirtual,
  hasNodeModulesSegment,
  relativeSpecifier,
} from "./project-paths.js";
import { absentBaseAssumption } from "./absent-base.js";
import { aliasChain } from "./alias-chain.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { bindingSpecifier } from "./symbols-syntax.js";
import type { UnbuiltEntry } from "./workspace-entries.js";

/** What one assumption reaches in a program. */
export interface AssumedReach {
  /** The assumption's name in a link's `data.assumes`; of several bases that
   * are not there, all of them (`EACH`). */
  readonly label: string;
  /** The checkout files that can see an assumed import; undefined: all. */
  readonly files: ReadonlySet<string> | undefined;
  /** The global names by which a file that writes one is reached; undefined:
   * whether it reaches every file can hang on any name. */
  readonly written: ReadonlySet<string> | undefined;
  /** The program files an assumed import leads to, directly or not. */
  readonly through: ReadonlySet<string>;
  /** The program files that are there without the assumption. */
  readonly ordinary: ReadonlySet<string>;
  /** Whether a module specifier is resolved by the assumption. */
  readonly imports: (specifier: ts.StringLiteralLike) => boolean;
  /** Whether a file an assumed import leads to declares a module so named. */
  readonly declares: (module: string) => boolean;
  /** Whether a name exists only under the assumption. */
  readonly names: (name: ts.Identifier) => boolean;
  /** The assumption that a base which is not there leads a name to no other
   * file: of the names that lead into the project, for which it is not made
   * (`withheld`), or of all. */
  readonly absentBase?: "project" | "all";
}

/** Why the compiler included a file (its FileIncludeKind; not public). */
const IMPORT = 3;
const REFERENCES = new Set([4, 5, 7]);
interface IncludeReason {
  kind: number;
  file?: string;
  index?: number;
}
type Compiler = ts.Program & {
  getFileIncludeReasons(): ReadonlyMap<string, readonly IncludeReason[]>;
  getResolvedModuleFromModuleSpecifier(
    literal: ts.StringLiteralLike,
  ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
};
/** What the compiler's parser and binder record on a file. */
type Source = ts.SourceFile & {
  path: string;
  imports?: readonly ts.StringLiteralLike[];
  moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
  patternAmbientModules?: readonly {
    pattern: { prefix: string; suffix: string };
  }[];
  identifiers: ReadonlyMap<string, string>;
  commonJsModuleIndicator?: ts.Node;
  locals?: ts.SymbolTable;
  symbol?: ts.Symbol;
  jsGlobalAugmentations?: ts.SymbolTable;
  redirectInfo?: { redirectTarget: { path: string } };
};
/** Between the names in one label. */
const EACH = "\0";
interface Edge {
  readonly to: string;
  readonly assumed: boolean;
  readonly augments: boolean;
}

/** Whether a file declares a module of this name (`declare module "x"`). */
function declaresModule(source: Source, name: string): boolean {
  return (
    (!ts.isExternalModule(source) &&
      !!source.locals?.has(`"${name}"` as ts.__String)) ||
    !!source.patternAmbientModules?.some(
      ({ pattern: { prefix, suffix } }) =>
        name.length >= prefix.length + suffix.length &&
        name.startsWith(prefix) &&
        name.endsWith(suffix),
    )
  );
}

/** What a file declares globally: a script's own names, `declare global`,
 * `export as namespace`, JavaScript's `globalThis.x = ...`, and the modules
 * of a script, in quotes. */
export const globalNames = (file: ts.SourceFile): string[] =>
  globalTables(file)
    .flatMap((table) => [...(table?.keys() ?? [])])
    .map((name) => ts.unescapeLeadingUnderscores(name));

/** The symbols by those names, in the compiler's tables: a file bound by a
 * program. */
export function globalTables(
  file: ts.SourceFile,
): readonly (ts.SymbolTable | undefined)[] {
  const source = file as Source;
  const tables: (ts.SymbolTable | undefined)[] = [
    source.jsGlobalAugmentations,
    source.symbol?.globalExports,
  ];
  if (!ts.isExternalModule(source) && !source.commonJsModuleIndicator)
    tables.push(source.locals);
  for (const name of source.moduleAugmentations ?? [])
    if (ts.isIdentifier(name))
      tables.push(
        (name.parent as unknown as { symbol?: ts.Symbol }).symbol?.exports,
      );
  return tables;
}

/** A checker, with its lookup of a name (not public). */
type NameChecker = ts.TypeChecker & {
  resolveName(
    name: string,
    location: undefined,
    meaning: ts.SymbolFlags,
    excludeGlobals: boolean,
  ): ts.Symbol | undefined;
};

/** Whether a file names `name` as a member: `globalThis.name`, of a value or
 * a type, `window["name"]`, or taken out of an object. */
function writesAsMember(source: ts.SourceFile, name: string): boolean {
  const named = (node: ts.Node | undefined) =>
    !!node &&
    (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
    node.text === name;
  const visit = (node: ts.Node): boolean =>
    (ts.isPropertyAccessExpression(node) && named(node.name)) ||
    (ts.isQualifiedName(node) && named(node.right)) ||
    (ts.isElementAccessExpression(node) && named(node.argumentExpression)) ||
    (ts.isIndexedAccessTypeNode(node) &&
      ts.isLiteralTypeNode(node.indexType) &&
      named(node.indexType.literal)) ||
    (ts.isBindingElement(node) && named(node.propertyName ?? node.name)) ||
    !!ts.forEachChild(node, (child) => visit(child) || undefined);
  return visit(source);
}

/**
 * Whether a module's own declaration or import stands for all a global name
 * means (value, type, namespace), so that the module never writes the global.
 * A script's declaration merges with the global instead, and a module can
 * still reach it through `globalThis` or add to it in `declare global`.
 */
function hidesGlobal(
  checker: NameChecker,
  source: Source,
  name: string,
): boolean {
  const own = source.locals?.get(ts.escapeLeadingUnderscores(name)) as
    | (ts.Symbol & { exportSymbol?: ts.Symbol })
    | undefined;
  const global = checker.resolveName(
    name,
    undefined,
    ts.SymbolFlags.All,
    false,
  );
  if (!own || !global || !ts.isExternalModule(source)) return false;
  const meanings = (symbol: ts.Symbol) =>
    symbol.flags & ts.SymbolFlags.Alias
      ? symbol.flags | checker.getAliasedSymbol(symbol).flags
      : symbol.flags;
  // An exported declaration's meanings are on its export.
  const mine = meanings(own) | (own.exportSymbol?.flags ?? 0);
  const all = meanings(global);
  const { Value, Type, Namespace } = ts.SymbolFlags;
  return (
    [Value, Type, Namespace].every((part) => !(all & part) || mine & part) &&
    !globalNames(source).includes(name) &&
    !writesAsMember(source, name)
  );
}

/**
 * The checkout files that can see one of `seeds` (program paths): those that
 * import or reference it, directly or through other files, and those a
 * declaration of a reached file gets to without an import: the files that
 * write a global name only reached files declare, that import an ambient
 * module of one, or that see a module one augments. No files for every file: a
 * reached file adds to a global that others declare too. Files reached by a
 * name come last, so it is known whether that conclusion needs one.
 */
function filesSeeing(
  program: ts.Program,
  sources: ReadonlyMap<string, Source>,
  outgoing: ReadonlyMap<string, readonly Edge[]>,
  seeds: Iterable<string>,
  ordinary: ReadonlySet<string>,
): Pick<AssumedReach, "files" | "written"> {
  const importers = new Map<string, string[]>();
  for (const [from, edges] of outgoing)
    for (const { to } of edges) {
      const known = importers.get(to);
      if (known) known.push(from);
      else importers.set(to, [from]);
    }
  const checker = program.getTypeChecker() as NameChecker;
  const reached = new Set(seeds);
  const written = new Set<string>();
  /** Whether one of them adds to a global that others declare. */
  const follow = (byName: boolean): boolean => {
    for (const path of reached) {
      const source = sources.get(path)!;
      for (const from of importers.get(path) ?? []) reached.add(from);
      if (source.fileName.endsWith(".json")) continue;
      for (const { to, augments } of outgoing.get(path) ?? [])
        if (augments) reached.add(to);
      const names = globalNames(source);
      for (const name of names) {
        if (name.startsWith('"')) continue;
        written.add(name);
        const declarations =
          checker.resolveName(name, undefined, ts.SymbolFlags.All, false)
            ?.declarations ?? [];
        if (
          declarations.some((declaration) => {
            const other = (declaration.getSourceFile() as Source).path;
            return other !== path && ordinary.has(other);
          })
        )
          return true;
      }
      // A checkout file that writes one of these names reaches it, whatever
      // else the name stands for there; an installed one, unless the name is its
      // own: many packages declare the same small types.
      const augmented = new Set(
        source.moduleAugmentations
          ?.filter(ts.isStringLiteral)
          .map(({ text }) => text),
      );
      if (
        names.length ||
        augmented.size ||
        source.patternAmbientModules?.length
      )
        for (const [other, target] of sources)
          if (
            (byName &&
              names.some(
                (name) =>
                  target.identifiers.has(name) &&
                  !(
                    other.includes("/node_modules/") &&
                    hidesGlobal(checker, target, name)
                  ),
              )) ||
            target.imports?.some(
              ({ text }) => augmented.has(text) || declaresModule(source, text),
            )
          )
            reached.add(other);
    }
    return false;
  };
  if (follow(false)) return { files: undefined, written: new Set() };
  if (follow(true)) return { files: undefined, written: undefined };
  const files = new Set(
    [...reached]
      .map((path) => fromVirtual(sources.get(path)!.fileName))
      .filter((path) => path !== undefined),
  );
  return { files, written };
}

function reachOf(
  program: ts.Program,
  label: string,
  assumed: Pick<AssumedReach, "imports" | "names" | "absentBase">,
  loaders: ReadonlySet<string>,
): AssumedReach | undefined {
  const compiler = program as Compiler;
  const sources = new Map<string, Source>();
  // program-reader: assumed-imports (scoped-readers.ts PROGRAM_READERS)
  for (const source of program.getSourceFiles() as readonly Source[])
    sources.set(source.path, source);
  const seeds = new Set(loaders);
  const entries = new Set(loaders);
  const outgoing = new Map<string, Edge[]>();
  const ordinary = new Set<string>();
  const reasons = compiler.getFileIncludeReasons();
  for (const path of sources.keys())
    for (const { kind, file, index } of reasons.get(path) ?? []) {
      const from = file === undefined ? undefined : sources.get(file);
      if (!from || (kind !== IMPORT && !REFERENCES.has(kind))) {
        // A root, a default library or an automatic type package.
        ordinary.add(path);
        continue;
      }
      // The compiler counts a file's imports, then its augmentations.
      const imports = from.imports ?? [];
      const augmented =
        kind === IMPORT
          ? from.moduleAugmentations?.[index! - imports.length]
          : undefined;
      const literal =
        kind === IMPORT ? (imports[index!] ?? augmented) : undefined;
      const rests =
        !!literal &&
        ts.isStringLiteralLike(literal) &&
        assumed.imports(literal);
      if (rests) {
        seeds.add(from.path);
        entries.add(path);
      }
      const edges = outgoing.get(from.path) ?? [];
      edges.push({ to: path, assumed: rests, augments: !!augmented });
      outgoing.set(from.path, edges);
    }
  if (!seeds.size) return undefined;
  const follow = (reached: Set<string>, assumedToo: boolean) => {
    for (const path of reached)
      for (const edge of outgoing.get(path) ?? [])
        if (assumedToo || !edge.assumed) reached.add(edge.to);
    return reached;
  };
  follow(ordinary, false);
  // A file only the assumption brings into the program can declare globals
  // or modules, or augment one, for files that never import it.
  for (const path of sources.keys()) if (!ordinary.has(path)) seeds.add(path);
  const through = follow(entries, true);
  // Two installs of one package version share the first one's declarations.
  for (const path of through) {
    const shared = sources.get(path)?.redirectInfo?.redirectTarget.path;
    if (shared !== undefined) through.add(shared);
  }
  return {
    label,
    ...assumed,
    ...filesSeeing(program, sources, outgoing, seeds, ordinary),
    through,
    ordinary,
    declares: (module) =>
      [...through].some((path) => declaresModule(sources.get(path)!, module)),
  };
}

/** What each assumption `program` rests on reaches in it. */
export function assumedReaches(
  program: ts.Program,
  host: ts.CompilerHost,
  model: ProjectModel,
  group: ProjectGroup,
): AssumedReach[] {
  const compiler = program as Compiler;
  const notes = model.unbuiltEntries(host);
  const reaches: (AssumedReach | undefined)[] = [];
  for (const [label, stated] of [
    [unbuiltEntryAssumption, false],
    [statedEntryAssumption, true],
  ] as const) {
    const rests = (entry: UnbuiltEntry | undefined) =>
      entry?.assumed === true && (entry.proof === "build-config") === stated;
    if (!notes || ![...notes.values()].some(rests)) continue;
    reaches.push(
      reachOf(
        program,
        label,
        {
          imports: (specifier) => {
            const resolved =
              compiler.getResolvedModuleFromModuleSpecifier(
                specifier,
              )?.resolvedModule;
            return !!resolved && rests(notes.get(resolved));
          },
          names: () => false,
        },
        new Set(),
      ),
    );
  }
  // A base that is not there can say where any name leads that is not
  // relative: into the project, or out of it.
  const absent = group.absentBases.map(absentBaseAssumption);
  if (absent.length)
    for (const absentBase of ["project", "all"] as const)
      reaches.push(
        reachOf(
          program,
          absent.join(EACH),
          {
            imports: (specifier) => {
              if (relativeSpecifier(specifier.text)) return false;
              const to =
                compiler.getResolvedModuleFromModuleSpecifier(specifier)
                  ?.resolvedModule?.resolvedFileName;
              return (
                to !== undefined &&
                (absentBase === "all" ||
                  !hasNodeModulesSegment(model.realName(group, to)))
              );
            },
            names: () => false,
            absentBase,
          },
          new Set(),
        ),
      );
  // program-reader: renames (scoped-readers.ts PROGRAM_READERS)
  const loaders = new Map<string, ReadonlySet<number>>();
  for (const {
    fileName,
    path: at,
  } of program.getSourceFiles() as readonly Source[]) {
    const path = fromVirtual(fileName);
    const offsets = path === undefined ? [] : model.renames.get(path)?.assumed;
    if (offsets?.length) loaders.set(at, new Set(offsets));
  }
  if (loaders.size) {
    reaches.push(
      reachOf(
        program,
        "bundler-require",
        {
          // Also `(0, require)("x")` and `module.require("x")`.
          imports: ({ parent }) =>
            ts.isCallExpression(parent) &&
            [
              ...(loaders.get((parent.getSourceFile() as Source).path) ?? []),
            ].some(
              (at) => parent.expression.pos <= at && at < parent.expression.end,
            ),
          names: (name) => {
            const source = name.getSourceFile() as Source;
            return !!loaders.get(source.path)?.has(name.getStart(source));
          },
        },
        new Set(loaders.keys()),
      ),
    );
  }
  return reaches.filter((reach) => reach !== undefined);
}

/** The assumptions an answered link of one file rests on. */
export function assumptionReader(state: ExtractionState) {
  const ex = state as Extraction;
  const { checker, context, file, path } = state;
  const reaches = context.assumed.filter(
    ({ files }) => !files || files.has(path),
  );

  /** The declaration's own name, for a node that binds one. */
  const nameOf = (at: ts.Node): ts.Node | undefined =>
    ts.isImportSpecifier(at) ||
    ts.isExportSpecifier(at) ||
    ts.isNamespaceImport(at) ||
    ts.isImportClause(at)
      ? at.name
      : at;

  /**
   * Whether names alone settle the link without the assumption: a module
   * specifier resolved without it, or a name whose declaration is found by
   * scope and imports, by no route the assumption is part of. A member is
   * found through its receiver's type, which can come from anywhere the
   * file reaches, unless the receiver is `this` or declared here.
   */
  function settled(
    kind: string,
    node: ts.Node,
    found: Targets,
    reach: AssumedReach,
  ): boolean {
    if (kind === "implements") return false;
    const here = (declaration: ts.Node) => declaration.getSourceFile() === file;
    const declarations = found.declarations ?? [];
    if (ts.isStringLiteralLike(node) && !found.receiver)
      return (
        !!reach.files && !reach.imports(node) && !reach.declares(node.text)
      );
    const at = nameOf(node);
    if (!at || !ts.isMemberName(at)) return false;
    if (ts.isIdentifier(at) && reach.names(at)) return false;
    const symbol = ex.symbolOf(at);
    if (!symbol || symbol === LIMIT) return false;
    const alias = !!(symbol.flags & ts.SymbolFlags.Alias);
    const own: readonly ts.Node[] =
      (alias ? checker.getAliasedSymbol(symbol) : symbol).declarations ?? [];
    // The member a destructured name stands for, not the name's own.
    if (!own.length || declarations.some((other) => !own.includes(other)))
      return false;
    if (found.receiver && reach.absentBase && known(found.receiver, reach))
      return own.every(
        (at) => !reach.through.has((at.getSourceFile() as Source).path),
      );
    if (found.receiver)
      return (
        ts.isExternalModule(file) &&
        own.length === declarations.length &&
        own.every(here) &&
        ex.stableReceiver(found.receiver)
      );
    // A global is there without the assumption when another file declares it.
    if (!alias && own.every(here))
      return ts.isExternalModule(file) || !!reach.files;
    if (alias && reach.absentBase && byRelativeNames(symbol, own, reach))
      return true;
    const without = alias
      ? (path: string) => !reach.through.has(path)
      : (path: string) => reach.ordinary.has(path);
    return (
      !!reach.files &&
      own.every((declaration) =>
        without((declaration.getSourceFile() as Source).path),
      )
    );
  }

  /** Whether an import leads to these declarations by relative names alone,
   * each step's file the one that its name says: an `export *` between them
   * can have gone by another. */
  function byRelativeNames(
    symbol: ts.Symbol,
    own: readonly ts.Node[],
    reach: AssumedReach,
  ): boolean {
    const chain = aliasChain(checker, symbol);
    return chain.every((step, index) => {
      if (!(step.flags & ts.SymbolFlags.Alias)) return true;
      const next = chain[index + 1];
      const after: readonly ts.Node[] =
        next && next.flags & ts.SymbolFlags.Alias
          ? (next.declarations ?? [])
          : own;
      const specifier = bindingSpecifier(step);
      const there = specifier
        ? checker.getSymbolAtLocation(specifier)?.declarations
        : step.declarations;
      return (
        (!specifier ||
          (ts.isStringLiteralLike(specifier) && !reach.imports(specifier))) &&
        after.length > 0 &&
        after.every((at) =>
          there?.some((one) => one.getSourceFile() === at.getSourceFile()),
        )
      );
    });
  }
  /** Whether a value's type is known without the names that lead into the
   * project otherwise: all that it is made of comes, by relative names, from
   * files that see none of them, or from the library. */
  function known(value: ts.Node, reach: AssumedReach, depth = 0): boolean {
    if (
      !reach.files ||
      depth > 16 ||
      value.kind === ts.SyntaxKind.ThisKeyword ||
      value.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isImportTypeNode(value) ||
      (ts.isStringLiteralLike(value) && reach.imports(value)) ||
      (ts.isCallExpression(value) && isDynamicImportCallee(value.expression))
    )
      return false;
    if (ts.isIdentifier(value)) {
      const { parent } = value;
      if (
        ((ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent)) &&
          parent.name === value) ||
        (ts.isQualifiedName(parent) && parent.right === value)
      )
        return true;
      const symbol = ex.symbolOf(value);
      if (!symbol || symbol === LIMIT) return false;
      const alias = !!(symbol.flags & ts.SymbolFlags.Alias);
      const own =
        (alias ? checker.getAliasedSymbol(symbol) : symbol).declarations ?? [];
      return (
        own.length > 0 &&
        (!alias || byRelativeNames(symbol, own, reach)) &&
        own.every((at) => {
          const there = at.getSourceFile() as Source;
          if (there !== file) {
            const path = fromVirtual(there.fileName);
            return path === undefined || !reach.files!.has(path);
          }
          const typed =
            ts.isVariableDeclaration(at) || ts.isParameter(at)
              ? (at.type ?? at.initializer)
              : undefined;
          return !!typed && known(typed, reach, depth + 1);
        })
      );
    }
    return !ts.forEachChild(
      value,
      (child) => !known(child, reach, depth) || undefined,
    );
  }

  /** Whether a name written here is a global that another file of the project
   * declares. */
  function isGlobalElsewhere(name: ts.Node): boolean {
    if (!ts.isIdentifier(name) || ex.receiverOf(name)) return false;
    const symbol = ex.symbolOf(name);
    return (
      !!symbol &&
      symbol !== LIMIT &&
      !(symbol.flags & ts.SymbolFlags.Alias) &&
      !!symbol.declarations?.some((declaration) => {
        const source = declaration.getSourceFile();
        const there = fromVirtual(source.fileName);
        return (
          source !== file &&
          there !== undefined &&
          !hasNodeModulesSegment(there) &&
          globalNames(source).includes(name.text)
        );
      })
    );
  }

  const resting = (
    project: boolean,
    kind: string,
    at: ts.Node,
    found: Targets,
  ) =>
    reaches.filter(
      (reach) =>
        (reach.absentBase === "project") === project &&
        !settled(kind, at, found, reach),
    );
  return {
    /** The names of the assumptions that an answered link rests on. */
    labels: (kind: string, at: ts.Node, found: Targets): string[] =>
      resting(false, kind, at, found).flatMap(({ label }) => label.split(EACH)),
    /** Whether a name led it into the project that a base which is not there
     * could lead to another file: one that is not relative, or one written with
     * no import, as the base can say which files there are. */
    withheld: (kind: string, at: ts.Node, found: Targets): boolean =>
      context.assumedOutside.length > 0 &&
      (resting(true, kind, at, found).length > 0 ||
        [nameOf(at), found.receiver && ex.rootOf(found.receiver)].some(
          (name) => name && isGlobalElsewhere(name),
        )),
  };
}

/** The names by which the assumptions of a file's programs reach the files
 * that write one (`AssumedReach.written`), in order; true for any name. None
 * where they reach files by imports alone, undefined where there are none. */
export type ReachingNames = true | readonly string[];
export function reachingNames(
  all: Iterable<ReachingNames | undefined>,
): ReachingNames | undefined {
  let names: Set<string> | undefined;
  for (const one of all) {
    if (one === true) return true;
    if (one) names = new Set([...(names ?? []), ...one]);
  }
  return names && [...names].sort();
}
export const namesOfReaches = (reaches: readonly AssumedReach[]) =>
  reachingNames(
    reaches.map(({ written }) => (written ? [...written] : (true as const))),
  );

/** Whether two texts of a file write the same of these names. */
export function sameNames(
  before: ts.SourceFile,
  after: ts.SourceFile,
  among: ReachingNames | undefined,
): boolean {
  const names = (source: ts.SourceFile) => (source as Source).identifiers;
  const asked = among === true ? names(before).keys() : (among ?? []);
  return (
    (among !== true || names(before).size === names(after).size) &&
    [...asked].every(
      (name) => names(before).has(name) === names(after).has(name),
    )
  );
}

/** What the assumptions of a program reach, as text two programs share when
 * an edit changed nothing about it. */
export const reachText = (reaches: readonly AssumedReach[]): string =>
  JSON.stringify(
    reaches.map(({ label, files, written, through, ordinary }) => [
      label,
      files && [...files].sort(),
      written && [...written].sort(),
      [...through].sort(),
      [...ordinary].sort(),
    ]),
  );
