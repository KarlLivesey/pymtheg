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
      "another file in a loading program walked receivers into the edited file (its recorded receiverReads name it, or it has no record) and the edited file changes tokens, or a walk of the scoped analysis reaches its step budget; after an edit its dependents are extracted with, the walkers of what they read are too, and every walker in a loading program when its writes, imports or exports changed (scannedSurface)",
  },
  "assumed-imports": {
    where: "assumption-reach.ts reachOf",
    reads:
      "why the program includes each file, the import and reference graph, and what the files only an assumed import brings in declare beyond themselves",
    feeds: "the assumption labels of the files that reach an assumed import",
    declines:
      "what a loading program's assumptions reach changes, or files that see the edited one are extracted again in a program with an assumption",
  },
  "object-producers": {
    where:
      "object-producers.ts programWrites, returned, binding; extract-checked.ts writesOf and resolveChecked; extract-targets.ts provenLocalCall (the declaring file's writes and direct eval calls)",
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
      "scope",
      "shallow",
    ],
    declines:
      "never: each file's lookups have a memo of their own, and the files of a loading program that make some are extracted again when what they read changes (returns, initialisers and scopes inside bodies; everything else as `dependents`)",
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
    feeds:
      "whether the program's requested global types and runtime are complete",
    surface: ["types", "path", "lib", "hashbang"],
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
  "failed-files": {
    where:
      "extract-causes.ts dependences; analysis-extract.ts groupExtractor failed names",
    reads:
      "the declarations a link's names and receiver lead to, up to a binding of a failed file, and the global names the failed files declare",
    feeds: "invalid-code reasons and their causes",
    declines:
      "a loading program reads a nonquiet failure (a quiet one is bound by no name and declares no global, so no link rests on it), or the edited file newly names a failed file",
  },
  "declared-types": {
    where: "declared-types.ts declareNamedTypes",
    reads: "the named types every loaded file declares outside bodies",
    feeds: "the order the compiler creates them in",
    surface: ["shallow"],
  },
  "merged-overloads": {
    where: "extract-causes.ts failedFileCauses; merged-overloads.ts",
    reads:
      "the declarations, values and returned expressions a receiver's type is read from",
    feeds: "receiver-unverified for a member of an unordered overload's result",
    surface: ["inferred", "initializer", "return", "assign", "write"],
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
    where: "assumption-reach.ts assumedReaches, the free require/module names",
    reads: "each file's free require and module names",
    feeds: "the bundler assumption's labels",
    declines:
      "the edited file is renamed for the compiler, or what the assumption reaches changes",
  },
  "fresh-names": {
    where: "extract-context.ts namedPrograms and extractionState",
    reads: "the fresh compiler names registered on each source file",
    feeds: "keys in the source's original spelling",
    declines: "the old and new texts lead to different fresh names",
  },
  "untyped-names": {
    where: "handed-names.ts programNames",
    reads:
      "every file's functions with an untyped parameter and the names they go on under: top-level declarations, exports and assignments to exports",
    feeds: "which names of another file are looked at for uses of them",
    surface: ["shallow"],
  },
  "left-out": {
    where:
      "symbols-walk.ts isInLeftOut, asked by extract-checked.ts record and extract-calls.ts",
    reads:
      "whether a declaration of another file is in a function's body that is left out (minified.ts), which its line breaks alone can change",
    feeds: "`minified-code` in place of a target",
    surface: ["left-out"],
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
  | "scope"
  | "shallow"
  | "all"
  | "left-out"
  | "receiver"
  | "inferred"
  | "implicit-return";
