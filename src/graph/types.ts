// SPDX-License-Identifier: MIT
/** Project-relative POSIX paths. Ranges are half-open UTF-16 code-unit offsets, never bytes. */
export interface SourceRange {
  start: number;
  end: number;
}
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
export type ParseStatus = "clean" | "partial" | "failed";
export interface Diagnostic {
  message: string;
  range?: SourceRange;
  /** No problem: what the graph leaves out of the file on purpose. */
  leftOut?: true;
}
export interface SymbolDraft {
  /** Unique file-local key for connecting link sources. Not persistent identity. */
  key: string;
  name: string;
  kind: string;
  /** Position-independent scoped identity, e.g. Class.method or (*B).String. */
  identity: string;
  range: SourceRange;
  data?: Json;
}
/** A file's symbols and links from its syntax alone (`outline`). */
export interface Outline {
  symbols: SymbolDraft[];
  links: LinkDraft[];
}
export interface LinkDraft {
  sourceKey: string | null;
  kind: string;
  targetName: string;
  range: SourceRange;
  data?: Json;
}
export interface ParseResult {
  status: ParseStatus;
  /** Returned failures describe content by default. Operational failures must opt out
   * of content caching here, or throw (including cancellation/time/budget errors). */
  failureKind?: "content" | "transient";
  diagnostics: Diagnostic[];
  symbols: SymbolDraft[];
  links: LinkDraft[];
  data?: Json;
}
export interface SourceInput {
  path: string;
  text: string;
}
/** How many files, and how many characters of text they hold. */
export interface SourceSize {
  readonly files: number;
  readonly characters: number;
}
/** What reading one source in a worker gave: its result, or the error thrown. */
export type SourceOutcome<T> =
  | { readonly result: T }
  | { readonly error: string };
/** One file's parse from `parseMany`: its result, or the error `parse` threw. */
export type ParseOutcome = SourceOutcome<ParseResult>;
export interface ContextFile extends SourceInput {
  /** Hash of original bytes, even when decoding failed. */
  hash: string;
  status: "clean" | "failed";
  diagnostics: Diagnostic[];
  dependency?: import("./dependency-inputs.js").DependencyStamp;
  /** The module whose `followContexts` named this checkout file. */
  followedBy?: string;
  /** Git ignores this context file: it is read because another names it, and
   * is otherwise one like any other. */
  ignored?: true;
  /** Further paths named by this context but absent from the filtered walk. */
  missingContexts?: string[];
}
export interface GraphFile extends SourceInput {
  hash: string;
  module: string;
  version: string;
  result: ParseResult;
}
export interface GraphSymbol extends SymbolDraft {
  id: string;
  ordinal: number;
  file: string;
  module: string;
  status: ParseStatus;
}
/**
 * How the source proves a library target. Kinds that name only a unit, or
 * only make the target possible, are restricted (see libraryEvidence).
 */
export type LibraryEvidence =
  /** An import/use statement names the unit by its path. Unit only. */
  | "import-path"
  /** A name bound by an import of the unit, and the member selected from it. */
  | "import-binding"
  /** A fully qualified path written in the source names the unit and symbol. */
  | "qualified-path"
  /** An explicit trait or interface qualification (`<T as Trait>::m`). */
  | "explicit-trait"
  /** A language-declared builtin, intrinsic or global, by its declared name. */
  | "declared-builtin"
  /** A reference directive naming a declaration unit (`/// <reference lib>`). */
  | "reference-directive"
  /** A glob/dot import puts the unit in scope; the symbol is only possible. Never a link target. */
  | "glob-import"
  /**
   * The member's declaring owner is proven: the declaration was established
   * after alias, deref, trait or embedding selection, or by the type checker.
   * Never the receiver's type alone. Symbol required.
   */
  | "declaring-owner"
  /**
   * D24: the toolchain (rust-analyzer) names the declaration, and the symbol
   * is its normalised declaring path in the unit, not the path the code
   * writes. Symbol required; definite only on a full, gated toolchain run.
   */
  | "toolchain-declaring-path";
/**
 * A target outside the checkout: a library unit (level 1) or a symbol in it
 * (level 2). Never read from dependency sources, the network or a resolver.
 */
export interface LibraryTarget {
  /** Lowercase id, e.g. go, go-std, cargo, rust-std, npm, node, dom, typescript-lib. */
  ecosystem: string;
  /** Module path, crate or package name, or standard-library unit. */
  unit: string;
  /** Symbol path within the unit, as the unit spells it; absent for the unit itself. */
  symbol?: string;
  /** Only when the checkout's manifest or lockfile states it; never guessed. */
  version?: string;
  /**
   * Required with a version, and only then: the project path of the clean
   * context file (manifest or lockfile) in the snapshot that states it.
   */
  versionSource?: string;
  evidence: LibraryEvidence;
}
/** A stored library target: its deterministic, project-independent identity. */
export interface GraphLibrary extends LibraryTarget {
  id: string;
}
export interface GraphLink extends LinkDraft {
  id: string;
  file: string;
  module: string;
  origin: "parse" | "analysis";
  sourceId: string | null;
  targetId: string | null;
  /**
   * Two states: the complete target set is known, or it is not.
   * resolved: one target in the checkout (`targetId`), or a set of several
   * targets that are all real (build or cfg alternatives of one declaration,
   * union members, overloads), whose checkout members are `candidates` and
   * may be joined by library targets; library: exactly one library target
   * and nothing else; unresolved: the target set cannot be known.
   */
  resolution: "resolved" | "library" | "unresolved";
  /** The checkout members of a resolved set of several targets (else empty). */
  candidates: { id: string; status: ParseStatus }[];
  /** Present only when the link has library targets (sorted by id). */
  libraries?: GraphLibrary[];
  sourceStatus: ParseStatus;
  targetStatus: ParseStatus | null;
}
/** What a link points to: one target, one library, or a set. */
export type LinkDecision =
  | {
      targetId: string | null;
      candidateIds?: never;
      library?: never;
      libraries?: never;
    }
  | {
      library: LibraryTarget;
      targetId?: never;
      candidateIds?: never;
      libraries?: never;
    }
  | {
      /**
       * A complete set of several targets, all real (resolved): its
       * checkout members; with libraries, at least two targets in total.
       * Never a set of possibilities of which only one is right.
       */
      candidateIds: readonly string[];
      libraries?: readonly LibraryTarget[];
      targetId?: never;
      library?: never;
    };
export type LinkResolution = {
  linkId: string;
  /** The link's data as decided, where the decision changes it. */
  data?: Json;
} & LinkDecision;
/** What is stored of a module's files, read as its resolver asks for it:
 * the facts of one file can settle what another leaves open. */
export interface StoredFacts {
  /** The files whose `data.keyed` says something under one of these keys. */
  filesWith(keys: readonly string[]): Promise<readonly string[]>;
  /** Files' data (`ParseResult.data`), by path. */
  dataOf(paths: readonly string[]): Promise<ReadonlyMap<string, Json>>;
}
/**
 * What an analysis decided of its own files, by reference to the results it
 * returns: `decided` is in the order of a result's links, undefined where one
 * is open, and `symbols` are the result's own, in its order, under the ids
 * that the decisions name. A store numbers and writes a file from these.
 */
export interface DecidedFiles {
  decided: ReadonlyMap<string, readonly (LinkDecision | undefined)[]>;
  symbols: ReadonlyMap<string, readonly GraphSymbol[]>;
  links: readonly AddedLink[];
}
/** A relationship discovered after file parsing (e.g. implicit implements). */
export interface AddedLink {
  key: string;
  file: string;
  sourceId: string | null;
  kind: string;
  targetName: string;
  range: SourceRange;
  data?: Json;
  targetId?: string;
  candidateIds?: readonly string[];
  /** A definite library target. */
  library?: LibraryTarget;
  /** Library members of a set of several targets (with candidateIds). */
  libraries?: readonly LibraryTarget[];
}
export interface ResolutionResult {
  resolutions: readonly LinkResolution[];
  links: readonly AddedLink[];
  /** Reason for an open parsed link whose analysis stored no explanation. */
  missingLinkReason?: string;
}
export type ResolutionFile = Pick<GraphFile, "path" | "module"> & {
  result: Pick<ParseResult, "status" | "diagnostics" | "data" | "links">;
};
/** One page of a module's resolution input: a group of its files. */
export interface ResolutionPage {
  /** The files' records, without their text, symbols or links. */
  files: ResolutionFile[];
  /** The files' symbols. */
  symbols: GraphSymbol[];
  /** The files' parsed links, presented unresolved as `links` presents them. */
  links: GraphLink[];
}
/**
 * A module's unscoped resolution input read a page at a time
 * (`readsResolutionInput`): the module's own files, in path order.
 */
export interface ResolutionInput {
  readonly pages: () => AsyncGenerator<ResolutionPage>;
}
export interface ResolutionContext {
  projectId: string;
  /**
   * This index run's own values for this module, shared by its analysis
   * and its resolution and dropped when the run ends, however it ends.
   */
  runState?: Map<string, unknown>;
  signal?: AbortSignal;
  /**
   * Present, for an unscoped resolution, to a module that declares
   * `readsResolutionInput`; `files`, `symbols` and `links` are then empty.
   */
  input?: ResolutionInput;
  /**
   * Present with `input` to a module that declares `emitsResolutions`:
   * hands over the decisions for links in `file` and the links added in
   * `file`, staged until they are validated and written a page of files at
   * a time. Decisions the module also returns join them.
   */
  emitDecisions?: (
    file: string,
    decisions: { resolutions: LinkResolution[]; links: AddedLink[] },
  ) => void;
  /**
   * Every captured file: this module's with their facts, other modules' as
   * path, module and status only. Resolve from facts or the program
   * constructed by analyze, never disk.
   */
  files: readonly ResolutionFile[];
  contextFiles: readonly ContextFile[];
  /** This module's symbols. */
  symbols: readonly GraphSymbol[];
  /** Present where the store can be asked for files by their facts' keys. */
  stored?: StoredFacts;
  /** Parsed links to decide, presented unresolved. Other files' parse facts remain available in files. */
  links: readonly GraphLink[];
  /** If present, return decisions and derived links only for these files. */
  resolutionFiles?: ReadonlySet<string>;
  /** Absolute project root on disk (never read for facts: the snapshot is). */
  root?: string;
  /**
   * C-45: state this module kept from the session's last completed run,
   * present when the index runs in a session. A value is returned only
   * under the validity key it was kept with; the module's key must cover
   * every input the value was computed from.
   */
  kept?: import("./session.js").KeptState;
}
/**
 * The opt-in toolchain route for one module (`graph.toolchain.<module id>` in
 * .pymtheg/settings.json, passed as IndexOptions.toolchains). Absent when the
 * project has not opted in: running a toolchain is as trusted as building the
 * project. The module may read the project from disk under `root` and run its
 * language's own build chain; it must still return results for the supplied
 * snapshot.
 */
export interface ToolchainRequest {
  /** Absolute project root on disk. */
  root: string;
  /** The checkout, where `root` is a folder of it: no program in it is run. */
  checkout?: string;
  /** The module's setting, as written (e.g. true, or an absolute tool path). */
  setting: Json;
  /** A selected Cargo.toml for a trusted, rootless Rust checkout. */
  rustManifest?: string;
  /** `graph.rustAllFeatures`: run the all-features pass; `kept`: only take
   * the answers of one made before for exactly these inputs. */
  rustAllFeatures?: boolean | "kept";
  /** A kept run with unfinished build scripts counts only if it was made
   * since: what they lacked may be installed now. In epoch milliseconds. */
  scriptsSince?: number;
  /** Nobody waits for the run: its tools stand back for other work. */
  inBackground?: boolean;
  /** A server makes the run by itself: not after one that ran out of memory. */
  automatic?: boolean;
  /** Runs those packages below the root that wait (toolchain-nested.ts);
   * "others": but for one whose run was broken off. */
  rustNested?: true | "others";
  /** C-109: this machine's declared Rust compiler inputs (never committed). */
  rustInputs?: import("../shared/config.js").RustInputs;
  /** A rebuildable directory the module may use (built helpers, caches). */
  workDir: string;
  /** Where tools built from Pymtheg's own source are kept for every project (default: `workDir`). */
  toolsDir?: string;
  /** The caller's environment, for locating the user's own toolchain only. */
  environment: Readonly<Record<string, string | undefined>>;
  /**
   * Command policy for Rust, read from the index run's ownership baseline.
   * `source-first` uses a cached index and otherwise leaves the run for a
   * later index (state `stale`, pending).
   */
  rustRefresh?:
    | {
        mode: "check";
        key: string;
        probe: import("./languages/rust/toolchain.js").RustProbe;
        /** The folders that had no answers, and why: said until they are run. */
        roots?: import("./command-toolchain.js").RootWithoutAnswers[];
      }
    | { mode: "defer" }
    | { mode: "source-first" };
  signal?: AbortSignal;
  /** Runs a pass of the toolchain's programs, which can take an hour: others
   * may index the project meanwhile (commands.ts). */
  pass?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Adds a note to the index report (`toolchains`). */
  note(note: Json): void;
}
/**
 * A module's analysis input read by path (`readsAnalysisInput`): each
 * record as `files` would hold it. A module must not change them: one this
 * run parsed is the object the run goes on to store.
 */
export interface AnalysisInput {
  /** Every input path, in path order. */
  readonly paths: readonly string[];
  /** The records at these paths that are input, in path order. */
  readonly read: (paths: readonly string[]) => Promise<GraphFile[]>;
  /**
   * Every record is an object this thread holds: `read` gives them all as
   * they are, where sending them to a worker would copy each one.
   */
  readonly atHand?: true;
  /**
   * The same records' path, module and result, the result as its stored
   * JSON text: nothing is decoded, so a module can hand it to a worker as
   * text (no source text either). In path order.
   */
  readonly readFacts: (paths: readonly string[]) => Promise<FactsText[]>;
  /**
   * In a session that may keep a program (KeptState.programBytes): this
   * run's read, as a token, and what changed since the read of the last
   * completed run (`previous`): `readFacts` gives every other path's facts
   * as that read gave them. Paths that were not input then are not listed.
   */
  readonly since?: FactsSince;
}
export interface FactsSince {
  readonly token: string;
  readonly previous: string | undefined;
  readonly changed: ReadonlySet<string>;
}
/** One record's path, module and parse result as JSON text. */
export interface FactsText {
  path: string;
  module: string;
  result: string;
}
export interface ProjectAnalysisContext {
  projectId: string;
  /**
   * This index run's own values for this module, shared by its analysis
   * and its resolution and dropped when the run ends, however it ends.
   */
  runState?: Map<string, unknown>;
  /** Absolute project root on disk, for running the language's own tools. */
  root?: string;
  signal?: AbortSignal;
  /** Present only when the project opted in for this module's toolchain. */
  toolchain?: ToolchainRequest;
  dependencyInputs?: import("./dependency-inputs.js").DependencyInputs;
  /**
   * All this module's captured sources, including unchanged/reopened files.
   * Empty for a module that reads them by path from `input`.
   */
  files: readonly GraphFile[];
  /** Present for a module that declares `readsAnalysisInput`. */
  input?: AnalysisInput;
  /**
   * Present for a module that declares `lightAnalysisInput` or
   * `analysisLinkKinds`: the complete
   * stored records of these paths (each held one as parsed), where
   * `files` hands every unchanged record without its symbols and links.
   */
  fullRecords?: (paths: readonly string[]) => Promise<GraphFile[]>;
  /**
   * Present for a module that declares `emitsAnalysisResults`: hands over
   * one file's result, which is staged until the analysis returns. Results
   * the module also returns follow the emitted ones.
   */
  emit?: (file: AnalyzedFile) => void;
  /**
   * Present with `emit`: rewrites the emitted results, in the order they
   * were emitted, one at a time. `revise` returns the result to keep (the
   * same object when it is unchanged).
   */
  reviseEmitted?: (revise: (file: AnalyzedFile) => AnalyzedFile) => void;
  /**
   * Present for a module that declares `emitsResolutions`, whose analysis
   * can hand over its resolution too: takes the decisions for links in
   * `file` and the links added in `file`, as in ResolutionContext. The
   * `resolution` it returns holds the others.
   */
  emitDecisions?: ResolutionContext["emitDecisions"];
  /** All matching declared context files, including unchanged ones. Missing files are absent. */
  contextFiles: readonly ContextFile[];
  /**
   * The captured files other modules claim, by path and module, in path
   * order (nothing of them is read): the files a resolver is handed for
   * their paths, so an analysis that decides as its resolver does sees the
   * same tree.
   */
  otherFiles?: readonly { path: string; module: string }[];
  changedFiles: readonly string[];
  /** Prior facts for every edited file. Present only when a scoped result can be used. */
  previousFiles?: ReadonlyMap<string, GraphFile>;
  /**
   * With `previousFiles`, for a module that declares `scopesFileChanges`,
   * when files came or went: the stored records of its own that are gone,
   * and the other modules' files as the last index had them. A changed file
   * without prior facts is new.
   */
  removedFiles?: readonly GraphFile[];
  previousOtherFiles?: readonly { path: string; module: string }[];
  /**
   * With `previousFiles`: the stored links of some of those files, parsed
   * and added, with the decisions the last index stored for them. Their
   * writes wait for this analysis, so these are the last index's rows.
   */
  previousLinks?: (paths: ReadonlySet<string>) => Promise<GraphLink[]>;
  /**
   * Before full analysis, release stored results from the input array after
   * giving up scoped reuse. A caller drops any references to the old file
   * records and reads the same source snapshot back from `files`.
   */
  releaseStoredResults?: () => void;
  /** Includes deleted context paths. Analysis runs even when this list is empty. */
  changedContextFiles: readonly string[];
  /** C-45: kept state, as for ResolutionContext.kept. */
  kept?: import("./session.js").KeptState;
  /**
   * Reports which analysis path ran (C-38A). Given only when the module has
   * files in this index.
   */
  notePath?: (note: AnalysisPath) => void;
  /**
   * Reports a problem the run went on past, such as dependencies that
   * could not be fetched; the index result shows it as a warning.
   */
  notice?: (notice: ModuleNotice) => void;
  /** C-38A: no run finished completely before this one (the store's record). */
  firstIndex?: boolean;
  /** False when the user chose not to download missing dependencies. */
  fetchDependencies?: boolean;
  /**
   * False for a sync (auto-sync, a query's sync): a module may use the
   * dependency resolution it made before for unchanged manifests and locks
   * instead of asking its package manager online again. True or absent for
   * an explicit index.
   */
  refreshDependencies?: boolean;
  /**
   * Memory, in bytes, kept for analyses running at the same time: a module
   * that sizes its workers from free memory leaves this much of it.
   */
  reservedMemory?: number;
  /** Reports each file whose analysis is done, for index progress. */
  progress?: (path: string) => void;
  /** Completed input links in a whole-project pass, before derived links. */
  linkProgress?: ((done: number, total: number) => void) | undefined;
}
/** A module's problem the run went on past, for the index result. */
export interface ModuleNotice {
  code: string;
  message: string;
  files: string[];
  /** Answers may be incomplete because of it (see GraphResponse warnings). */
  incomplete?: boolean;
}
/**
 * The analysis path a module took for one index (C-38A), shown in the index
 * report: `reused` built no program, `scoped` extracted only edited files,
 * and `full` analysed every file.
 */
export interface AnalysisPath {
  path: "reused" | "scoped" | "full";
  /** The reasons scoped analysis was declined, in order. */
  declined?: readonly string[];
  /** Why the path needs no reason, such as "no previous index". */
  note?: string;
}
export interface AnalyzedFile {
  path: string;
  result: ParseResult;
}
export interface ScopedAnalysis {
  files: readonly AnalyzedFile[];
  /** All files whose decisions must be replaced, including every edited and analyzed file. */
  resolutionFiles: readonly string[];
  /**
   * The module's resolution of `resolutionFiles` over the records this
   * analysis writes, when the analysis has already computed it: the
   * indexer validates and writes it instead of calling `resolve` again.
   */
  resolution?: ResolutionResult | DecidedFiles;
}
/**
 * A whole-project analysis that also resolved every file over the records it
 * writes: the indexer validates and writes that resolution instead of
 * calling `resolve`.
 */
export interface ResolvedAnalysis {
  files: readonly AnalyzedFile[];
  resolution: ResolutionResult | DecidedFiles;
}
export interface LanguageModule {
  /** Also accept source files marked as UTF-16, in either byte order. */
  utf16Source?: true;
  id: string;
  version: string;
  /** Production discovery skips marked fixture modules without knowing their names. */
  testOnly?: boolean;
  extensions: readonly string[];
  filenames?: readonly string[];
  /** Globs: *, ?, **; basename match unless the pattern contains /. */
  patterns?: readonly string[];
  /** A file the language's own tooling treats as test code (Go's
   * `_test.go`). Deterministic, from the path alone. */
  testFile?: (path: string) => boolean;
  /** Optional path-based decline, before specificity selection. Must be deterministic. */
  accepts?: (path: string) => boolean;
  /** Snapshot-only project context. Same glob rules as patterns, independent of source claims. */
  contextFiles?: readonly string[];
  /**
   * Further walked checkout paths that the module's captured context files
   * name (a config's `extends`), captured as its context too. Pure: the
   * same contexts and walk give the same paths. Asked again with each new
   * capture until it names nothing new.
   */
  followContexts?: (
    contexts: readonly ContextFile[],
    walked: ReadonlySet<string>,
    /** Record a missing candidate so a later walk can notice its arrival. */
    missing?: (from: ContextFile, path: string) => void,
  ) => readonly string[];
  /** Requests a read-only, resolver-driven snapshot of installed declarations. */
  dependencyInputs?: true;
  /**
   * The files whose links a scoped analysis can decide otherwise though it
   * did not analyse them: those that rest on facts of the ones it did, whose
   * data was `before` and is `after` (`StoredFacts`).
   */
  reachedFiles?: (
    before: ReadonlyMap<string, Json>,
    after: ReadonlyMap<string, Json>,
    stored: StoredFacts,
  ) => Promise<readonly string[]>;
  /** Accepts previousFiles and can prove that some files' decisions still hold. */
  incrementalAnalysis?: true;
  /** Proves it also when files came or went (`removedFiles`). */
  scopesFileChanges?: true;
  /** Reads nothing of other modules' files, not even which there are: its
   * earlier analysis holds whichever of them come or go. */
  readsOwnFilesOnly?: true;
  /**
   * Reads its analysis input by path from `context.input`, a page at a
   * time, instead of being handed every record in `context.files`.
   */
  readsAnalysisInput?: true;
  /**
   * Is handed every unchanged record in `context.files` without its
   * result's symbols and links (empty), and reads the complete records it
   * needs through `context.fullRecords`: what it reads of other files'
   * links it records in their data. Held (changed) records are complete.
   */
  lightAnalysisInput?: true;
  /**
   * Is handed every unchanged record in `context.files` with links of these
   * kinds alone, and reads the complete records it needs through
   * `context.fullRecords`: of the files that it decides again. Not with its
   * toolchain on, whose facts are on every link.
   */
  analysisLinkKinds?: readonly string[];
  /**
   * Reads its unscoped resolution input a page of files at a time from
   * `context.input` instead of being handed every record, symbol and link.
   */
  readsResolutionInput?: true;
  /**
   * With `readsResolutionInput`: hands its decisions over grouped by file
   * through `context.emitDecisions` instead of returning them all at once,
   * also those its analysis makes.
   */
  emitsResolutions?: true;
  /**
   * Hands its analysis results over one file at a time through
   * `context.emit` instead of returning them all at once.
   */
  emitsAnalysisResults?: true;
  /**
   * Its full analysis of many files computes in a worker thread or in
   * processes, each within one graph heap (worker-heap.ts) or the memory
   * `context.reservedMemory` leaves, so another module's may run beside it
   * (indexer-overlap.ts).
   */
  analyzesApart?: true;
  /**
   * Reports its analysis path through `notePath` (C-38A). Only a module that
   * analyses in this process: a context cloned into a worker cannot carry
   * the function.
   */
  reportsAnalysisPath?: true;
  /**
   * C-55: in an index session, the indexer keeps this module's decoded
   * analysis records between runs and re-reads only the files written since. The module must not
   * change its inputs in place: they may be handed to the next run. The
   * test suite freezes them, so a module that does fails there. Each input
   * comes in the order the same read gives without a session.
   */
  keepsInput?: true;
  /** This resolver uses symbol and link facts without reading file records. */
  resolutionNeedsFiles?: false;
  /**
   * The files whose symbols this resolver decides `links` against. When
   * declared (and its input is not kept), the resolver is handed only those
   * of its files' symbols: its decisions must read no other symbol. The test
   * suite checks that by calling the resolver a second time with the same
   * context and every symbol, so it must support a repeated call.
   */
  resolutionSymbolFiles?: (links: readonly GraphLink[]) => Iterable<string>;
  parse?: (source: SourceInput) => ParseResult | Promise<ParseResult>;
  /**
   * Parses many files, each as `parse` would, yielding one outcome per
   * source in the order given. The indexer uses it for a large set of
   * changed files; a module whose parse is a function of the source alone
   * may spread the files over worker threads. Undefined when the set is not
   * worth that: each file is then parsed by `parse`.
   */
  parseMany?: (
    sources: readonly SourceInput[],
    signal?: AbortSignal,
  ) => AsyncIterable<ParseOutcome> | undefined;
  /**
   * For a module without `parse`: the symbols a file declares, from its
   * syntax alone, each as its analysis writes it (kind, identity and range,
   * so the stored ids agree), and its links from syntax alone (call sites,
   * with no target). A project's first index publishes them, the links
   * unresolved and the file marked partial, before the long analysis.
   * Undefined for a file its analysis will store failed (code that does
   * not parse).
   */
  outline?: (
    source: SourceInput,
  ) => Outline | undefined | Promise<Outline | undefined>;
  /**
   * Outlines files of `size`, each as `outline` would, yielding one
   * outcome per source in the order given, reading `sources` as it goes.
   * Undefined when they are not worth spreading over workers here. When the
   * workers fail it ends early, leaving the sources it did not hand them.
   * `runState` is the run's, for what its analysis can use of the parses.
   */
  outlineMany?: (
    sources: Iterable<SourceInput>,
    size: SourceSize,
    signal?: AbortSignal,
    runState?: Map<string, unknown>,
  ) => AsyncIterable<SourceOutcome<Outline | undefined>> | undefined;
  /** Explicit whole-program phase. May construct a compiler program from the supplied snapshot. */
  analyze?: (
    context: ProjectAnalysisContext,
  ) =>
    | readonly AnalyzedFile[]
    | ScopedAnalysis
    | ResolvedAnalysis
    | Promise<readonly AnalyzedFile[] | ScopedAnalysis | ResolvedAnalysis>;
  resolve?: (
    context: ResolutionContext,
    linkProgress?: ProjectAnalysisContext["linkProgress"],
  ) =>
    | readonly LinkResolution[]
    | ResolutionResult
    | Promise<readonly LinkResolution[] | ResolutionResult>;
  /**
   * Optional, for a module that records derived inputs (`derivedInput`):
   * whether every one it recorded still holds, decided from what is kept
   * and on disk, without running anything its analysis would run (a
   * package manager). A sync asks before skipping an unchanged module and
   * an explicit index before reusing a completion. Only true permits reuse.
   */
  derivedInputsCurrent?: (
    check: DerivedInputCheck,
  ) => boolean | Promise<boolean>;
}
/** What `derivedInputsCurrent` is given. */
export interface DerivedInputCheck {
  /** Verifying a completed index, including whether the module used a toolchain. */
  explicitIndex?: { toolchain: boolean };
  root: string;
  /** The module's captured context files, as its analysis is given them. */
  contextFiles: readonly ContextFile[];
  /** The module's recorded dependency inputs, derived ones among them. */
  recorded: readonly {
    path: string;
    dependency?: import("./dependency-inputs.js").DependencyStamp;
  }[];
  /** False when the user chose not to download missing dependencies. */
  fetchDependencies: boolean;
  /**
   * The module's state kept from the session's last completed run, when
   * the sync runs in a session. A value the check uses is kept only if it
   * sets it again.
   */
  kept?: import("./session.js").KeptState;
}
export interface SymbolQuery {
  name?: string;
  kind?: string;
  file?: string;
}
/** The stored origin and validity of a symbol, used to validate decisions. */
export type SymbolReference = Pick<
  GraphSymbol,
  "id" | "file" | "key" | "status"
>;
export interface Neighbourhood {
  symbols: GraphSymbol[];
  links: GraphLink[];
}
export type StorageResult<T> = T | Promise<T>;
/** First diagnostic and its optional half-open UTF-16 range in a failed source. */
export interface FailedFile {
  path: string;
  language: string;
  reason: string;
  range?: SourceRange;
}
/**
 * One module's resolution as the store writes it, validated from the present
 * state (C-22): `current` is analysisLinks(module), `desired` is
 * resolutionFacts over the same links and the present symbols.
 */
export interface ValidatedAnalysis {
  current: readonly GraphLink[];
  desired: readonly GraphLink[];
}
/**
 * The analysed links of a first index until they are decided, by the store's
 * number of their file. They are read as they were put, and never changed.
 */
export interface HeldLinks {
  put(file: number, links: readonly LinkDraft[]): void;
  at(file: number): readonly LinkDraft[] | undefined;
  release(file: number): void;
  /** The files that have links here. */
  files(): number[];
}
export interface GraphStorage {
  readonly projectId: string;
  /** Optional: where a run that writes a whole graph is to hold its links. */
  holdLinksIn?(held: HeldLinks | undefined): void;
  /**
   * A first index: takes what was decided of a module's files before they are
   * written, so that each is written once, with its links. False where the
   * store cannot: the decisions are then given after the files.
   */
  takeDecided?(
    module: string,
    decided: DecidedFiles,
    versionSource: (path: string) => boolean,
  ): boolean;
  /** Every file that decisions were taken for has been written, or throws. */
  decidedWritten?(): void;
  /**
   * Declared by a store whose six record reads (files, getFile, filesAt,
   * findSymbols, links, moduleLinks) return freshly decoded records that share
   * nothing with the store or with earlier reads. Other reads (e.g. contexts)
   * are not covered. The indexer then hands them to a
   * module as they are; otherwise it hands the module a deep copy.
   */
  readonly independentReads?: true;
  files(): StorageResult<GraphFile[]>;
  getFile(path: string): StorageResult<GraphFile | undefined>;
  /** Optional: the stored files at these paths (absent paths are skipped), decoding no others.
   * With `linkKinds` a store may leave out links of other kinds. */
  filesAt?(
    paths: readonly string[],
    linkKinds?: readonly string[],
  ): StorageResult<GraphFile[]>;
  /**
   * Optional: as `filesAt`, each result without its symbols and links
   * (empty arrays): a `lightAnalysisInput` module's input.
   */
  lightFilesAt?(paths: readonly string[]): StorageResult<GraphFile[]>;
  /** Optional: as `filesAt`, each result as its stored JSON text, decoding nothing. */
  factsTextAt?(paths: readonly string[]): StorageResult<FactsText[]>;
  /** Compact resolution input, with only the requested parsed link kinds. */
  resolutionFiles?(
    linkKinds: readonly string[],
    /** C-55: only these paths (all when absent). */
    paths?: readonly string[],
  ): StorageResult<ResolutionFile[]>;
  /**
   * C-55: a point in this connection's `replaceFile` calls, and the paths
   * written after one. Every file-level fact (record, symbols, resolver
   * projection) is written only by `replaceFile` and `removeFile`; removals
   * are not recorded, as readers assemble inputs only for paths stored now.
   */
  writeMark?(): number;
  pathsWrittenSince?(mark: number): Set<string>;
  /** C-55: each path's symbols, as `findSymbols({ file })` returns them. */
  symbolsOfFiles?(
    paths: readonly string[],
  ): StorageResult<Map<string, GraphSymbol[]>>;
  /** The module's files whose facts say something under one of these keys
   * (the names in `ParseResult.data.keyed`), in path order. */
  filesWithFacts?(
    module: string,
    keys: readonly string[],
  ): StorageResult<string[]>;
  /**
   * Optional light listing (path, module, status) that decodes no records.
   * The indexer otherwise derives it from files().
   */
  fileSummaries?(): StorageResult<
    {
      path: string;
      module: string;
      status: ParseStatus;
      hash?: string;
      version?: string;
    }[]
  >;
  /** Optional: one module's parsed links, as links() reports them. */
  moduleLinks?(module: string): StorageResult<GraphLink[]>;
  /**
   * Optional (C-22): one module's parsed links as a resolver receives them,
   * each a moduleLinks() record with no target, candidates or library
   * targets and resolution "unresolved". Fresh records, as independentReads.
   */
  moduleInputLinks?(module: string): StorageResult<GraphLink[]>;
  /**
   * Optional (C-22): every link of one module, parsed and added, as links()
   * reports them. With it, the indexer validates once and hands
   * replaceAnalysis the result (ValidatedAnalysis).
   */
  analysisLinks?(module: string): StorageResult<GraphLink[]>;
  /** Supports a validated replaceAnalysis for just the supplied paths. */
  analysisLinksAt?(
    module: string,
    paths: ReadonlySet<string>,
  ): StorageResult<GraphLink[]>;
  /** The parsed resolver input for just the supplied paths. */
  moduleInputLinksAt?(
    module: string,
    paths: ReadonlySet<string>,
  ): StorageResult<GraphLink[]>;
  /**
   * Optional: write transactions this connection began with the rollback
   * journal because another connection refused it the write-ahead log.
   */
  writesWithoutLog?(): number;
  /** Optional row counts; the indexer otherwise counts decoded reads. */
  counts?(): StorageResult<{
    symbols: number;
    links: number;
    unresolved: number;
    library?: number;
  }>;
  contexts(): StorageResult<ContextFile[]>;
  replaceContexts(files: readonly ContextFile[]): StorageResult<void>;
  /** Optional capability for backends predating failed-parse caching. */
  isParseFailure?(path: string): StorageResult<boolean>;
  /**
   * Optional (C-22): an index run marks the store before its first write
   * and clears the mark with its last. A mark found at the start means the
   * previous run did not finish; no stored analysis is then reused.
   */
  unfinishedIndexRun?(): StorageResult<boolean>;
  /**
   * Begins a run owned by this call; true when a mark of another run was
   * found (and taken over). Each later write of the run proves it still owns
   * the store, or throws without writing.
   */
  beginIndexRun?(): StorageResult<boolean>;
  /**
   * C-53: commits the run's mark now if the run has not written yet, so a
   * run that holds results before writing them is seen as unfinished by
   * any later run from that point on. Proves ownership like any write.
   */
  claimIndexRun?(): StorageResult<void>;
  /**
   * Builds the link indexes a first index left out while it wrote its early
   * rows; does nothing when this run left none out.
   */
  buildLinkIndexes?(): StorageResult<void>;
  /**
   * The run has written every file, analysed, and reads them from here on:
   * a first index may have written them where nothing found them yet.
   */
  finishFiles?(): StorageResult<void>;
  /**
   * C-62: a synchronous check the run's first write after this call makes
   * under its write lock, before it publishes anything: false means the
   * capture is stale, and the run writes nothing.
   */
  verifyIndexCapture?(verify: () => boolean, goOn?: boolean): void;
  /**
   * C-38A: whether a run finished completely before this one began (kept
   * across later runs, including a run taken over). Read in the run's
   * opening snapshot.
   */
  indexedBefore?(): StorageResult<boolean>;
  /** Module versions whose completed decisions this run found in its opening snapshot. */
  completedAnalysis?(): StorageResult<ReadonlyMap<string, string>>;
  /** An incomplete run retains its mark. A successful owned run records reusable module decisions. */
  finishIndexRun?(
    incomplete?: boolean,
    completed?: ReadonlyMap<string, string>,
  ): StorageResult<void>;
  /**
   * Runs `action` with its writes grouped into fewer, bounded commits
   * (C-37). Each write still succeeds or fails on its own.
   */
  writeBatch?<T>(action: () => Promise<T>): Promise<T>;
  failedFiles?(): StorageResult<FailedFile[]>;
  /**
   * parseFailure distinguishes cacheable parser failures from retryable
   * project failures. `early`: the run writes this file again once it is
   * analysed, so its record may leave out the symbols and links that its
   * own rows hold.
   */
  replaceFile(
    file: GraphFile,
    parseFailure?: boolean,
    early?: boolean,
  ): StorageResult<void>;
  removeFile(path: string): StorageResult<void>;
  findSymbols(query?: SymbolQuery): StorageResult<GraphSymbol[]>;
  symbolReferences?(ids: ReadonlySet<string>): StorageResult<SymbolReference[]>;
  links(): StorageResult<GraphLink[]>;
  outgoing(id: string, kind?: string): StorageResult<GraphLink[]>;
  /** Includes links where the symbol is one of several targets. */
  incoming(id: string, kind?: string): StorageResult<GraphLink[]>;
  unresolved(): StorageResult<GraphLink[]>;
  /** Optional: decides links of any module; no index run does. */
  resolveLinks?(resolutions: readonly LinkResolution[]): StorageResult<void>;
  /**
   * Atomically replace this module's derived links and all its target
   * decisions. `validated`, when given, is what the store would derive from
   * `result` (C-22); a store may ignore it and derive its own.
   */
  replaceAnalysis(
    module: string,
    result: ResolutionResult,
    validated?: ValidatedAnalysis,
  ): StorageResult<void>;
  neighbourhood(
    id: string,
    depth: number,
    kind?: string,
  ): StorageResult<Neighbourhood>;
  close(): StorageResult<void>;
}
