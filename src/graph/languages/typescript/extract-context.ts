// SPDX-License-Identifier: MIT
import { typesAsked, type TypesAsked } from "./endless-types.js";
import ts from "typescript";
import { globalTypeAvailability } from "./global-types.js";
import type { LibraryTarget, LinkDraft, SymbolDraft } from "../../types.js";
import { fromVirtual } from "./project.js";
import type { AssumedReach } from "./assumption-reach.js";
import type { entryProvenance, UnbuiltEntry } from "./workspace-entries.js";
import { libraryReader } from "./library.js";
import { propertyWrite, staticName } from "./object-producers.js";
import { nameRestorer, type FreshNames, type Renamed } from "./rename.js";
import { isScopedDeclaration, keyOf, setKeyNames } from "./symbols.js";
import type { targetResolution } from "./extract-targets.js";
import type { unitConflictReaders } from "./extract-conflicts.js";
import type { checkedResolution } from "./extract-checked.js";
import type { failedFileCauses } from "./extract-causes.js";
import type { outsideTargets } from "./extract-outside.js";
import type { moduleLinks } from "./extract-modules.js";
import type { nameLookups } from "./extract-lookup.js";
import type { callLinks } from "./extract-calls.js";
import type { nodeVisitor } from "./extract-visit.js";
import type { valueReferences } from "./extract-values.js";
import type { objectImplements } from "./extract-implements.js";
import type { FailedMerge } from "./failed-bindings.js";
import type { OpenCall } from "./handed-extract.js";
import { askedName } from "./handed-names.js";
import { isLoad } from "./handed-modules.js";
import { indexIdentifiers } from "./identifier-index.js";
import type { NodeGlobals } from "./node-type-globals.js";

/** Per-file context for module-system names (see rename.ts). */
export interface RenameContext {
  fresh: FreshNames;
  explicitTypes: boolean;
  /** The installed `@types/node`'s global names, when one is above the config. */
  nodeGlobals?: NodeGlobals | undefined;
  /** Present when this file's compiler text was renamed. */
  renamed?: Renamed | undefined;
  /** Resolves a module specifier from a file to a captured path, if any. */
  resolveModule: (specifier: ts.StringLiteralLike) =>
    | {
        path?: string;
        withoutExtension?: boolean;
        reason?: "directory-import-not-allowed-in-esm";
      }
    | undefined;
  hasDenoImports: boolean;
  selectSpecifier: (
    specifier: string,
    from: string,
    literal?: ts.StringLiteralLike,
  ) => string | undefined;
  workspaceReason: (
    specifier: string,
    from: string,
    lookups: readonly string[],
    includeInstalled?: boolean,
  ) => string | undefined;
  workspaceBoundaryKnown: (from: string) => boolean;
  /** The source that the entry of a package of the workspace means, where the
   * entry itself is not there (entry-sources.ts): `lookups`, the files that
   * the compiler tried for this import. */
  entrySource: (
    specifier: string,
    from: string,
    lookups: readonly string[],
  ) => string | undefined;
  /** Whether some package's entry can mean this file. */
  isEntrySource: (path: string) => boolean;
  unbuilt?: ReturnType<typeof entryProvenance>;
  /** What the program's assumptions reach (assumption-reach.ts). */
  assumed: readonly AssumedReach[];
  /** What every link out of the project rests on. */
  assumedOutside: readonly string[];
  /** Nodes whose checker lookups overflowed before. */
  skip: ReadonlySet<string>;
  /**
   * What a captured target file is: a module, a script (no exports),
   * invalid (a syntax error: failed, absent from every program), or
   * unavailable (failed for another reason).
   */
  moduleKind: (path: string) => "module" | "script" | "invalid" | "unavailable";
  /** Whether this program would include any failed file. */
  anyFailed: boolean;
  /** Those files. */
  unread: ReadonlySet<string>;
  /**
   * Identifier names that occur in the text of the program's failed files,
   * with those files: an unseen declaration can only introduce such a name.
   */
  failedNames: ReadonlyMap<string, readonly string[]>;
  /** By name, the declarations those files merge into other files'. */
  failedMerges: ReadonlyMap<string, readonly FailedMerge[]>;
}
// program-reader: node-evidence (scoped-readers.ts PROGRAM_READERS)
export const programNodeEvidence = new WeakMap<ts.Program, boolean>();
/** Names that, unbound anywhere in a program, are evidence of Node. */
export const NODE_NAMES: ReadonlySet<string> = new Set([
  "process",
  "__dirname",
  "__filename",
]);

// These syntax classifiers are exported by the pinned compiler alongside its
// checker. Assignment targets include updates, destructuring and for-in/of.
export const syntax = ts as typeof ts & {
  getAssignmentTargetKind: (node: ts.Node) => number;
  isInExpressionContext: (node: ts.Node) => boolean;
};

export function insideWith(node: ts.Node): boolean {
  return !!ts.findAncestor(
    node,
    (at) =>
      !!at.parent &&
      ts.isWithStatement(at.parent) &&
      at.parent.statement === at,
  );
}

/** A link target recorded by analysis: a symbol key inside a captured file. */
export interface TargetFact {
  file: string;
  key: string;
}
/** What a usage can mean: a call needs something callable, a type position a type. */
export type Meaning = "call" | "value" | "type" | "any";
export interface Targets {
  targets: TargetFact[];
  unbuiltEntry?: UnbuiltEntry;
  viaSpecifier?: ts.StringLiteralLike;
  libraryFacts?: LibraryTarget[];
  /** With `targets`, all that the compiler names in a call that stays open. */
  possibleLibraries?: LibraryTarget[];
  /** Written outside identity independent of missing checker declarations. */
  lexicalLibrary?: boolean;
  /** Whether the lookup passed through an import alias. */
  viaAlias?: boolean;
  /** The receiver of a member lookup, if any. */
  receiver?: ts.Expression | undefined;
  /** For `invalid-code`: the failed file(s) that caused it (never a target). */
  cause?: readonly string[];
  /** For `invalid-code`: what in valid code depends on the failed file. */
  via?: string;
  /** The declarations recorded as targets (for the own-member test). */
  declarations?: readonly ts.Node[];
  /** Unresolved with no declaration found anywhere (not even outside the project). */
  noAnswer?: boolean;
  competingTypes?: readonly string[];
  /**
   * C-42: the library candidates are the declarations, in several library
   * units, of one global compiler symbol (a merged environment global).
   */
  mergedGlobal?: boolean;
  /**
   * Why there is no complete target set: external, local, no-symbol,
   * missing-module, external-package, unresolved-alias, computed-specifier.
   */
  reason?: string;
}
/** Thrown when the checker overflows: retry with `key` in RenameContext.skip. */
export class CheckerLimit extends Error {
  constructor(readonly key: string) {
    super(`The TypeScript checker exhausted its stack at ${key}`);
  }
}
/** Stands for a checker lookup that exhausted the stack. */
export const LIMIT = Object.freeze({ flags: 0 }) as unknown as ts.Symbol;
/** moduleReason: the compiler did not type the specifier, but it names a captured file. */
export const CAPTURED = "\0captured";
/** A `/// <reference path>` to a failed file is broken, not missing. */
export const REFERENCE_PATHS = true;
/** The one constructor of a failed link: no targets, the cause required. */
export const invalid = (
  files: readonly string[],
  via: string,
  receiver?: ts.Expression,
): Targets => ({
  targets: [],
  reason: "invalid-code",
  cause: [...new Set(files)].sort(),
  via,
  ...(receiver ? { receiver } : {}),
});
/** What a name lookup found: a symbol, or why there is none, and the member's receiver. */
export interface Lookup {
  symbol?: ts.Symbol | undefined;
  /** The member name looked up, when there is a receiver. */
  name?: string | undefined;
  reason?: string;
  receiver?: ts.Expression | undefined;
  /** Without a receiver, the parameter a member is destructured from. */
  owner?: ts.ParameterDeclaration;
  at?: ts.Node;
  construct?: boolean;
  memberCall?: boolean;
  typeQuery?: boolean;
  recoveredMember?: boolean;
  /** The one merged declaration of `symbol` that the call's signature selects. */
  selected?: ts.Declaration;
  /** A member described for other files, not a link of this one: whether its
   * units are one merged global (C-42) is not asked, as a whole declaration
   * file is checked for it. */
  described?: true;
  /** For a receiver the checker types `any`: the members of what flows into it. */
  flowed?: readonly ts.Symbol[];
}
export { isEntityChain } from "./symbols-syntax.js";

export const requiredProperty = (element: ts.BindingElement) =>
  element.dotDotDotToken || element.initializer
    ? undefined
    : staticName(element.propertyName ?? element.name);

// program-reader: fresh-names (scoped-readers.ts PROGRAM_READERS)
export const namedPrograms = new WeakSet<ts.Program>();

/** Library reads for one importing file (library.ts `forImporter`). */
export type ImporterReader = ReturnType<
  ReturnType<typeof libraryReader>["forImporter"]
>;
/** The values one file's extraction shares between its parts. */
export interface ExtractionState {
  file: ts.SourceFile;
  checker: ts.TypeChecker;
  program: ts.Program;
  captured: ReadonlySet<string>;
  incompleteConfig: boolean;
  context: RenameContext;
  uncertainAt: Set<number>;
  uncertainReason: (offset: number) => string;
  freshExportNames: Set<string>;
  path: string;
  importer: ImporterReader;
  globals: ReturnType<typeof globalTypeAvailability>;
  importerOf: (node: ts.Node) => ImporterReader;
  symbols: SymbolDraft[];
  links: LinkDraft[];
  keys: Set<string>;
  lexicalReferences: Map<string, Set<ts.Node>>;
  scopedNames: Set<string>;
  /** The file's functions whose untyped parameters callers settle, and its
   * objects and namespaces that can hold one. */
  askedNames: ReadonlySet<string>;
  /** Its `import("…")` and `require("…")`. */
  loads: readonly ts.CallExpression[];
  propertyWrites: NonNullable<ReturnType<typeof propertyWrite>>[];
  moduleKey: string;
  range: (node: ts.Node) => { start: number; end: number };
  missingNode: boolean;
  /** A declared type package other than node's is absent from the program. */
  missingTypes: boolean;
  /** The calls written without an answer, which values handed over can
   * settle (handed-extract.ts). */
  openCalls: OpenCall[];
  limitHit: boolean;
  limited: boolean;
  /** What the compiler gave up on in this file (endless-types.ts). */
  types: TypesAsked;
}
/** Makes the shared values of one file's extraction. */
export function extractionState(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  program: ts.Program,
  captured: ReadonlySet<string>,
  incompleteConfig: boolean,
  context: RenameContext,
  library: ReturnType<typeof libraryReader>,
): ExtractionState {
  // Keys spell the source's names (setKeyNames): every file of the program
  // learns the program's fresh names before any key of it is made.
  if (!namedPrograms.has(program)) {
    namedPrograms.add(program);
    // Made outside this function (C-64): a closure made here would hold
    // this program and checker in every file's entry, lib files included.
    const restorer = nameRestorer(context.fresh);
    // program-reader: fresh-names (scoped-readers.ts PROGRAM_READERS)
    for (const source of program.getSourceFiles())
      setKeyNames(source, restorer);
  }
  const uncertainAt = new Set(context.renamed?.uncertain ?? []);
  const uncertainReason = (offset: number) =>
    context.renamed?.reasons[offset] ?? "dynamic-scope";
  const freshExportNames = new Set(Object.values(context.fresh.local));
  const path = file.fileName.slice(1);
  const importer = library.forImporter(path);
  const globals = globalTypeAvailability(program, (source) =>
    library.isNodeTypeFile(source),
  );
  // Declared `@types/*` packages the program does not have (automatic type
  // entries, when `types` is not set): each may declare or merge any global.
  const missingDeclared = context.explicitTypes
    ? []
    : [...library.declaredTypePackages(path)].filter(
        (name) => !globals.available.has(name),
      );
  // Node's own types expected and absent: its installed declarations, when
  // there are some, say which globals it declares (extract-checked.ts).
  const missingNode =
    (!globals.hasNode && globals.expectsNode) ||
    missingDeclared.includes("node");
  // Another declared type package absent: nothing says what it declares.
  const missingTypes = missingDeclared.some((name) => name !== "node");
  const importers = new WeakMap<ts.SourceFile, typeof importer>();
  const importerOf = (node: ts.Node) => {
    const source = node.getSourceFile();
    if (source === file) return importer;
    let reader = importers.get(source);
    if (!reader) {
      reader = library.forImporter(fromVirtual(source.fileName) ?? path);
      importers.set(source, reader);
    }
    return reader;
  };
  const symbols: SymbolDraft[] = [];
  const links: LinkDraft[] = [];
  const keys = new Set<string>();
  const lexicalReferences = new Map<string, Set<ts.Node>>();
  const scopedNames = new Set<string>();
  const askedNames = new Set<string>();
  const loads: ts.CallExpression[] = [];
  const propertyWrites: NonNullable<ReturnType<typeof propertyWrite>>[] = [];
  const collectNames = (node: ts.Node): void => {
    if (isScopedDeclaration(node)) {
      const name = (node as ts.NamedDeclaration).name;
      if (name && ts.isIdentifier(name)) scopedNames.add(name.text);
    }
    if (
      node.kind === ts.SyntaxKind.PropertyAccessExpression ||
      node.kind === ts.SyntaxKind.ElementAccessExpression ||
      node.kind === ts.SyntaxKind.CallExpression
    ) {
      const written = propertyWrite(node, syntax.getAssignmentTargetKind);
      if (written) propertyWrites.push(written);
    }
    if (ts.isCallExpression(node) && isLoad(node)) loads.push(node);
    const asked = askedName(node);
    if (asked !== undefined) askedNames.add(asked);
  };
  // Uses of names are looked up later: one walk serves both.
  indexIdentifiers(file, collectNames);
  const moduleKey = keyOf(file);
  const range = (node: ts.Node) => ({
    start: node.getStart(file),
    end: node.end,
  });
  return {
    file,
    checker,
    program,
    captured,
    incompleteConfig,
    context,
    uncertainAt,
    uncertainReason,
    freshExportNames,
    path,
    importer,
    globals,
    importerOf,
    symbols,
    links,
    keys,
    lexicalReferences,
    scopedNames,
    askedNames,
    loads,
    propertyWrites,
    moduleKey,
    range,
    missingNode,
    missingTypes,
    openCalls: [],

    // The checker recurses once per inference step and can exhaust the stack.
    // After an overflow its internal state is not trustworthy (a retried lookup
    // may silently answer "no symbol"), so an overflow aborts this extraction
    // with CheckerLimit; the caller rebuilds the program and retries with that
    // node in `skip`, whose links are then `compiler-limit` without asking.
    limitHit: false,
    limited: false,
    types: typesAsked(checker),
  };
}
type TargetPart = ReturnType<typeof targetResolution>;
type ConflictPart = ReturnType<typeof unitConflictReaders>;
type CheckedPart = ReturnType<typeof checkedResolution>;
type CausePart = ReturnType<typeof failedFileCauses>;
type OutsidePart = ReturnType<typeof outsideTargets>;
type ModulePart = ReturnType<typeof moduleLinks>;
type LookupPart = ReturnType<typeof nameLookups>;
type CallPart = ReturnType<typeof callLinks>;
type VisitPart = ReturnType<typeof nodeVisitor>;
type ValuePart = ReturnType<typeof valueReferences>;
type ImplementsPart = ReturnType<typeof objectImplements>;
/** One file's extraction: its shared values and every part's functions. */
export interface Extraction
  extends ExtractionState,
    TargetPart,
    ConflictPart,
    CheckedPart,
    CausePart,
    OutsidePart,
    ModulePart,
    LookupPart,
    CallPart,
    VisitPart,
    ValuePart,
    ImplementsPart {}
