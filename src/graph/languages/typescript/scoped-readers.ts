// SPDX-License-Identifier: MIT
/** The program-wide readers the scoped re-index path (scoped.ts) accounts for, and the named surface parts. */

/** Tests only: surface parts left out, to show that each program-wide reader's contribution is needed. */
export const surfaceTesting = { omit: new Set<string>() };

/**
 * Every place where the TypeScript module, producing one file's result, reads
 * other files other than through the checker: a loop over a program's source
 * files, its resolved modules or type directives, or a cache keyed by
 * program or checker. Each such line in the module carries a
 * `// program-reader: <name>` marker naming its entry here, so a new reader
 * says what the scoped path compares for it.
 * `surface` lists the parts of the edited file's surfaces that hold
 * everything the reader reads of it (values, not only targets); `declines`
 * says when the scoped path is not used because of it; `outside` says why
 * the edited file's text cannot reach it.
 */
export const PROGRAM_READERS: Record<
  string,
  {
    where: string;
    reads: string;
    feeds: string;
    surface?: readonly SurfacePart[];
    declines?: string;
    outside?: string;
  }
> = {
  "receiver-arms": {
    where:
      "extract-checked.ts receiverReaders and resolveChecked; receiver-arms-member-writes.ts memberWrites; receiver-arms-references.ts moduleImports",
    reads: "receiver producers and the uses of values throughout the program",
    feeds: "literal member call targets and the shared receiver walk cache",
    surface: ["receiver"],
    declines:
      "another file in a loading program walks receivers and the edited file changes tokens or also walks receivers",
  },
  "assumed-workspace-entry": {
    where:
      "analysis-workspace.ts assumedDependents and declaringFiles; analysis-group.ts analyzeGroup differential",
    reads:
      "the reverse import and reference graph and declarations made visible only by an assumed workspace entry",
    feeds: "the files checked without the assumed entry",
    declines: "a loading program uses an assumed workspace entry",
  },
  "object-producers": {
    where:
      "object-producers.ts knownWrites, returned, binding; extract-checked.ts producerReaders and resolveChecked",
    reads:
      "every file's writes with their values (assignments, ++, for-of, destructuring), property writes, Object.assign/defineProperty/Reflect.set, delete, returns and whether a function's end is reachable, initialisers and binding defaults, function declarations",
    feeds:
      "another file's object-literal member links (candidates, unverified)",
    surface: [
      "write",
      "assign",
      "reflect",
      "delete",
      "return",
      "arrow",
      "initializer",
      "implicit-return",
      "shallow",
    ],
    declines:
      "the edited file makes a lookup the depth limit or a cycle cut (its answers depend on order)",
  },
  "node-evidence": {
    where: "extract-context.ts programNodeEvidence; extract.ts extractFile",
    reads:
      "every file's hashbang, import and export specifiers, require and import() calls, import types, and unbound process, __dirname, __filename and require",
    feeds: "whether every file of the program gets Node's library targets",
    surface: ["hashbang", "shallow", "call-module", "import-type", "node-name"],
  },
  "global-types": {
    where: "global-types.ts programTypes",
    reads:
      "every file's /// <reference> directives and hashbang, the program's resolved type directives",
    feeds: "which test-framework and runtime globals the program has",
    surface: ["types", "path", "lib", "hashbang"],
  },
  "test-setups": {
    where: "extract-targets.ts programTestSetups and ambientGlobal",
    reads:
      "every file's side-effect imports (top-level statements) and require calls",
    feeds: "the test framework units of bare test globals",
    surface: ["shallow", "call-module"],
  },
  "test-globals": {
    where: "extract-targets.ts capturedTestGlobals",
    reads: "the declarations of installed test-framework packages",
    feeds: "the library targets of test globals",
    outside: "only installed declaration files, never a checkout source",
  },
  "typings-conflicts": {
    where:
      "extract-conflicts.ts declarationCheckers, unitConflictsByProgram and conflictingUnitPairs",
    reads: "the installed declaration files' globals and compiler diagnostics",
    feeds: "whether library targets from multiple typings units conflict",
    surface: ["inferred", "shallow"],
    outside: "the scan reads installed declaration files only",
  },
  "module-resolution": {
    where:
      "workspace-entries-provenance.ts entryProvenance; analysis-extract.ts groupExtractor; global-types.ts globalTypeAvailability",
    reads: "the program's resolved modules and type directives",
    feeds: "unbuilt-entry provenance, library units",
    surface: ["shallow", "call-module", "import-type", "path", "types"],
  },
  "failed-file-walk": {
    where:
      "taint-walk.ts computeTaint; taint.ts and taint-state.ts checker state; extract-causes.ts judges; judge-model.ts program budgets; analysis-extract.ts groupExtractor failed-file summary",
    reads:
      "every valid file's declarations and what they refer to, toward failed files, and the program's unseen paths",
    feeds:
      "invalid-code and taint reasons, with a bounded sample for unknown dependence",
    declines:
      "a loading program reads a nonquiet failure, reaches a taint limit, or reads a failed file and the edit changes syntax; also the edited file uses the structural judge or a dependence graph",
  },
  "instantiation-bound": {
    where: "checker-bound.ts boundFor",
    reads: "the per-call instantiation bound a test sets for a checker",
    feeds:
      "where warm-up and failed-file walk calls stop (warm-up and failed-file-walk cover the outcomes)",
    outside: "a number per checker; it reads no file",
  },
  "taint-observation": {
    where: "taint.ts taintOf diagnostics",
    reads: "the program's captured files for size and failure counts",
    feeds: "the taint walk's diagnostic log",
    outside: "observation only; no graph decision reads the log",
  },
  "default-lib": {
    where: "judge-core.ts globalInterface",
    reads: "the compiler's default library files",
    feeds: "container element types in the failed-file judge",
    outside: "default library files only",
  },
  "warm-up": {
    where: "analysis-session.ts warmProgram",
    reads: "every file through the checker, in program order",
    feeds: "the checker's caches (the order W2-D fixes)",
    surface: ["inferred"],
  },
  "checker-caches": {
    where: "global-types-node.ts receiverCache",
    reads: "the checker's types of receivers",
    feeds: "Node library receivers",
    surface: ["inferred"],
  },
  "own-file": {
    where:
      "analysis-session.ts failNonReturning; analysis-group.ts analyzeGroup, the syntactic diagnostics pass",
    reads: "each file's own flow graph and syntax",
    feeds: "that file's own failure",
    declines: "the edited file's failures change (new failures)",
  },
  "compiler-limits": {
    where:
      "analysis-session.ts buildOnce, the stack-limit and binder reproduction",
    reads: "which file the binder was in when the compiler stopped",
    feeds: "a compiler-limit failure",
    declines:
      "a program reached a compiler limit (a stored result it cannot stand on)",
  },
  renames: {
    where: "analysis-group.ts analyzeGroup, the free require/module renames",
    reads: "each file's free require and module names",
    feeds: "the neutral program for the bundler assumption",
    declines: "the edited file is renamed for the compiler",
  },
  "fresh-names": {
    where: "extract-context.ts namedPrograms and extractionState",
    reads: "the fresh compiler names registered on each source file",
    feeds: "keys in the source's original spelling",
    declines: "the old and new texts lead to different fresh names",
  },
  "loaded-by": {
    where: "analysis-group.ts analyzeGroup; analysis-scoped.ts scopedAnalysis",
    reads: "which files each program loads",
    feeds: "the stored loadedBy of every result",
    declines: "the loading programs are unknown or change",
  },
};

/** The named parts of the two surfaces (see PROGRAM_READERS). */
export type SurfacePart =
  | "hashbang"
  | "commonjs"
  | "path"
  | "types"
  | "lib"
  | "pragma"
  | "import-type"
  | "call-module"
  | "reflect"
  | "return"
  | "arrow"
  | "initializer"
  | "delete"
  | "assign"
  | "write"
  | "node-name"
  | "shallow"
  | "all"
  | "receiver"
  | "inferred"
  | "implicit-return";
