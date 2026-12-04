// SPDX-License-Identifier: MIT
// The state one TypeScript observation run builds up. Each analysis phase in
// the typescript-*.ts modules reads and extends it through plain functions.
import ts from "typescript";
import { posix } from "node:path";
import { hash } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import type { BindingWrite } from "./mutations.js";
import { type ObservedGraph, type ObservedSource } from "./schema.js";

export type ObserveTypescriptOptions = {
  projectId?: string | null;
  sourcePaths?: readonly string[];
  discoveryComplete?: boolean;
  visitBudget?: number;
  fileVisitBudget?: number;
};

export type RequiredOrigin = {
  path: string;
  file?: ts.SourceFile;
  name?: string;
  nested?: true;
};

export type MutationWrite = BindingWrite;
export type EscapeSite = { target: ts.Node; site: ts.Node; owner: string };
type ObservedNode = ObservedGraph["nodes"][number];

/** Deterministic visit counters; exceeding them throws the shared sentinel. */
export interface Budget {
  visits: number;
  fileVisits: number;
  fileBudget: number;
  readonly total: number;
  readonly fileOverride: number | undefined;
  /** One shared sentinel; every catch recognises it by identity. */
  readonly exceeded: Error;
}

export interface TsObservation {
  readonly files: readonly ObservedSource[];
  readonly bytes: number;
  readonly virtual: Map<string, ts.SourceFile>;
  readonly sourcePaths: Set<string>;
  readonly host: ts.CompilerHost;
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly printer: ts.Printer;
  readonly nodes: ObservedGraph["nodes"];
  readonly edges: ObservedGraph["edges"];
  readonly diagnostics: ObservedGraph["diagnostics"];
  readonly budget: Budget;
  // Declarations and their identities.
  readonly nodeIds: Map<ts.Node, string>;
  readonly owners: Map<ts.Node, string>;
  readonly names: Map<string, number>;
  readonly parseFailures: Set<string>;
  readonly implemented: Set<string>;
  readonly bindingIds: Set<string>;
  readonly originIndependentTargets: Set<string>;
  readonly declarationFailures: Set<string>;
  readonly relationshipFailures: Set<string>;
  // Receiver, instance and class mutation facts.
  readonly mutated: Set<ts.Symbol>;
  readonly writtenInstanceMembers: Set<ts.Declaration>;
  readonly instanceMembers: Map<
    ts.ClassLikeDeclaration,
    Map<string, ts.ClassElement[]>
  >;
  readonly escaped: Set<ts.Symbol>;
  readonly extendedClasses: Set<ts.Symbol>;
  readonly instanceOriginsVisited: Set<ts.Node>;
  readonly inheritanceFamilies: {
    owner: ts.ClassLikeDeclaration;
    bases: ts.Expression[];
  }[];
  // CommonJS export shape.
  readonly ambiguousExports: Set<ts.SourceFile>;
  readonly exportWrites: Map<ts.SourceFile, Map<string, number>>;
  readonly exportForwards: Map<ts.SourceFile, Set<ts.SourceFile>>;
  readonly exportObjectAliases: Map<string, Set<string>>;
  readonly forwardedModuleObjects: Set<string>;
  readonly exportObjectWrites: Set<string>;
  readonly escapedModuleObjects: Set<string>;
  readonly moduleMemberAliases: NonNullable<
    ObservedGraph["moduleMemberAliases"]
  >;
  readonly inheritanceForwards: NonNullable<
    ObservedGraph["inheritanceForwards"]
  >;
  // Require origins.
  readonly requiredSymbols: Set<ts.Symbol>;
  readonly requiredConsumers: Map<ts.Symbol, Set<ts.Symbol>>;
  readonly originSources: Map<
    ts.Symbol,
    { node: ts.Node; field?: string; nested?: true }[]
  >;
  readonly originValues: Map<ts.Symbol, RequiredOrigin[]>;
  readonly requiredSymbolCache: WeakMap<ts.Node, ts.Symbol | undefined>;
  originsComplete: boolean;
  solvingOrigins: boolean;
  // Target resolution after mutation analysis.
  mutationComplete: boolean;
  readonly retainedIds: Set<string>;
  readonly byId: Map<string, ObservedNode>;
  readonly targetCache: Map<ts.Symbol, string | null | undefined>;
  readonly receiverCaches: readonly [
    Map<ts.Symbol, boolean>,
    Map<ts.Symbol, boolean>,
  ];
}

/** Validates the captured files and builds the program they are read from. */
export function createObservation(
  input: readonly ObservedSource[],
  options: ObserveTypescriptOptions,
): TsObservation {
  if (input.length > 10000)
    throw Error("Observation exceeds 10,000 captured files");
  const files = [...input].sort((a, b) => compareText(a.path, b.path));
  const virtual = new Map<string, ts.SourceFile>();
  let bytes = 0;
  for (const file of files) {
    if (
      file.path.startsWith("/") ||
      file.path.includes("\\") ||
      file.path.split("/").includes("..")
    )
      throw Error("Observation source paths must be project-relative");
    if (file.hash !== hash(file.text))
      throw Error("Captured source hash does not match its text");
    bytes += Buffer.byteLength(file.text);
    if (bytes > 32 * 1024 * 1024)
      throw Error("Observation exceeds 32 MiB of source text");
    const name = "/" + file.path;
    if (virtual.has(name)) throw Error("Duplicate captured file " + file.path);
    virtual.set(
      name,
      ts.createSourceFile(
        name,
        file.text,
        ts.ScriptTarget.Latest,
        true,
        /\.tsx$/i.test(name)
          ? ts.ScriptKind.TSX
          : /\.jsx$/i.test(name)
            ? ts.ScriptKind.JSX
            : /\.[cm]?js$/i.test(name)
              ? ts.ScriptKind.JS
              : ts.ScriptKind.TS,
      ),
    );
  }
  const sourcePaths = new Set(
    (options.sourcePaths ?? files.map((f) => f.path)).map((f) => "/" + f),
  );
  const directories = new Set<string>(["/"]);
  for (const name of sourcePaths) {
    let directory = posix.dirname(name);
    while (!directories.has(directory)) {
      directories.add(directory);
      directory = posix.dirname(directory);
    }
  }
  const host: ts.CompilerHost = {
    getSourceFile: (file) => virtual.get(file),
    getDefaultLibFileName: () => "/__no_library__.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (file) => sourcePaths.has(file),
    readFile: (file) => virtual.get(file)?.text,
    directoryExists: (directory) => directories.has(directory),
    getDirectories: (directory) =>
      [...directories].filter(
        (path) => posix.dirname(path) === directory && path !== directory,
      ),
  };
  const program = ts.createProgram(
    [...virtual.keys()],
    {
      noLib: true,
      types: [],
      allowJs: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
    host,
  );
  return {
    files,
    bytes,
    virtual,
    sourcePaths,
    host,
    program,
    checker: program.getTypeChecker(),
    printer: ts.createPrinter({
      removeComments: true,
      newLine: ts.NewLineKind.LineFeed,
    }),
    nodes: [],
    edges: [],
    diagnostics: [],
    budget: {
      visits: 0,
      fileVisits: 0,
      fileBudget: 0,
      total:
        options.visitBudget ??
        Math.min(16_000_000, Math.max(2_000_000, bytes * 2)),
      fileOverride: options.fileVisitBudget,
      exceeded: Error("observation budget"),
    },
    nodeIds: new Map(),
    owners: new Map(),
    names: new Map(),
    parseFailures: new Set(),
    implemented: new Set(),
    bindingIds: new Set(),
    originIndependentTargets: new Set(),
    declarationFailures: new Set(),
    relationshipFailures: new Set(),
    mutated: new Set(),
    writtenInstanceMembers: new Set(),
    instanceMembers: new Map(),
    escaped: new Set(),
    extendedClasses: new Set(),
    instanceOriginsVisited: new Set(),
    inheritanceFamilies: [],
    ambiguousExports: new Set(),
    exportWrites: new Map(),
    exportForwards: new Map(),
    exportObjectAliases: new Map(),
    forwardedModuleObjects: new Set(),
    exportObjectWrites: new Set(),
    escapedModuleObjects: new Set(),
    moduleMemberAliases: [],
    inheritanceForwards: [],
    requiredSymbols: new Set(),
    requiredConsumers: new Map(),
    originSources: new Map(),
    originValues: new Map(),
    requiredSymbolCache: new WeakMap(),
    originsComplete: true,
    solvingOrigins: false,
    mutationComplete: true,
    retainedIds: new Set(),
    byId: new Map(),
    targetCache: new Map(),
    receiverCaches: [new Map(), new Map()],
  };
}

export function beginFile(obs: TsObservation, file: ts.SourceFile) {
  obs.budget.fileVisits = 0;
  obs.budget.fileBudget =
    obs.budget.fileOverride ??
    Math.max(10000, Math.min(1000000, file.text.length * 4));
}

export function checkBudget(obs: TsObservation) {
  const budget = obs.budget;
  if (
    ++budget.visits > budget.total ||
    ++budget.fileVisits > budget.fileBudget ||
    obs.nodes.length >= 100000 ||
    obs.edges.length >= 1000000
  )
    throw budget.exceeded;
}

export function budgetDiagnostic(
  obs: TsObservation,
  file: ts.SourceFile,
  phase: string,
) {
  const budget = obs.budget;
  obs.diagnostics.push({
    span: { file: file.fileName.slice(1), start: 0, end: 0 },
    severity: "warning",
    message: `Code ${phase} incomplete for this file: deterministic observation budget reached (${obs.files.length} files, ${obs.bytes} source bytes; ${budget.visits} visits of ${budget.total} total, ${budget.fileVisits} of ${budget.fileBudget} for this file/pass; maximum 100,000 declarations and 1,000,000 edges). Capture a narrower source scope to inspect omitted relationships or declarations.`,
  });
}

/** Rethrows anything other than the observation's own budget sentinel. */
export function rethrowUnlessBudget(obs: TsObservation, error: unknown) {
  if (error !== obs.budget.exceeded) throw error;
}
