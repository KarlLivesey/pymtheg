// SPDX-License-Identifier: MIT
import type { AbsentBase } from "./absent-base.js";
import { posix } from "node:path";
import ts from "typescript";
import { compare } from "../../identity.js";
import type { ContextFile, GraphFile } from "../../types.js";
import {
  type DependencyInputs,
  dependencyDirectoryExists,
  installedProvider,
  readDependency,
} from "../../dependency-inputs.js";
import { denoImports, denoImportSyntax } from "./deno.js";
import { knownNames } from "./known-names.js";
import {
  workspaceLinks,
  type Manifest,
  type WorkspaceCatalogs,
} from "./workspace.js";
import { workspaceEntries, type UnbuiltEntry } from "./workspace-entries.js";
import { buildSources } from "./workspace-entries-build.js";
import { entrySources } from "./entry-sources.js";
import { namedSources } from "./workspace-entries-named.js";
import {
  classify,
  freshNames,
  mayMention,
  renameShadowed,
  type FreshNames,
  type ModuleNames,
  type Renamed,
} from "./rename.js";
import {
  configPreference,
  forced,
  INFERRED,
  readConfigs,
} from "./project-configs.js";
import {
  addVirtualFile,
  createVirtualFileSystem,
  linkVirtualPackage,
  snapshotAccess,
  workspaceRoute,
} from "./project-files.js";
import {
  inferredComponents,
  scanImports,
  type ImportScan,
} from "./project-inferred.js";
import {
  type KnownTypes,
  nearestTypes,
  type OutsideTypes,
} from "./nearest-types.js";
import type { AddedPackage } from "./added-types.js";
import {
  declarationParses,
  type NodeGlobals,
  readNodeGlobals,
} from "./node-type-globals.js";
import {
  createHost,
  askingHost,
  type HostState,
  type ProgramLoad,
  type SharedAnswers,
} from "./project-host.js";
import {
  depthOf,
  grouped,
  relativeSpecifier,
  toVirtual,
  underDirectory,
} from "./project-paths.js";
import { statistics } from "./module-claims.js";
import {
  forgetParses,
  keptParses,
  libraryResolutions,
  parsesAfter,
  sharedParses,
  type KeptParses,
  type SharedParses,
} from "./project-parses.js";
import { workspaceOutput } from "./project-resolution.js";
import { sharedBaseRule } from "./project-shared-base.js";
import {
  declaredGlobals,
  syntaxFailure,
  type SyntaxFailure,
} from "./project-syntax.js";

export {
  CONTEXT_PATTERNS,
  detachLibraryFiles,
  fromVirtual,
  keptLibraryFiles,
  LIB_ROOT,
  matchesPathAlias,
  missingLibrary,
  relativeSpecifier,
  releaseLibraryFiles,
  toVirtual,
} from "./project-paths.js";
export {
  declaredGlobals,
  heritageErrors,
  syntaxFailure,
  type SyntaxFailure,
} from "./project-syntax.js";

/**
 * Project model for the snapshot: which config owns each source, with which
 * compiler options, and a compiler host that serves only captured text.
 * Every project path is presented to the compiler as "/" + relative path.
 */
export interface ProjectGroup {
  /** Owning config path, or null for an inferred project (no config includes the file). */
  config: string | null;
  /** Checkout-relative config directory or inferred package directory. */
  directory: string;
  /**
   * An inferred project's name, "(inferred) " and its first file: the files
   * no config includes are split by package and import closure
   * (project-inferred.ts).
   */
  name?: string;
  options: ts.CompilerOptions;
  /** Type packages in `types` that only the nearest config of an inferred
   * project names: its program drops one that does more than add to it
   * (added-types.ts). */
  added?: readonly AddedPackage[];
  /** The parsed config selected ambient packages before the snapshot host forced defaults. */
  explicitTypes?: boolean;
  /** The global names the installed `@types/node` above the config declares (node-type-globals.ts). */
  nodeGlobals?: NodeGlobals;
  references?: readonly ts.ProjectReference[];
  roots: string[];
  /** Limitations that make every owned file's facts partial. */
  limitations: string[];
  /** Bases its configs name that are not there: the rest of them stands. */
  absentBases: AbsentBase[];
  /** Non-fatal config diagnostics, recorded on owned files. */
  notes: string[];
  /** Whether the config names its own `files`/`include` (not inherited or default). */
  explicitSelection?: boolean;
  /** Why this config is unusable; every file it owns is failed with this message. */
  failure?: string;
}
/**
 * Per-file results of a model that the next model of the same files reuses
 * (kept between index runs, `IndexSession`): each is a pure function of the
 * file's text, whether it is an ES module, and the fresh names, which `key`
 * records. Only the files of the model that made it are in it.
 */
export interface ModelMemo {
  /** The fresh names every entry was computed with (JSON). */
  fresh: string;
  /** A JS file's renames (null: none, its text unchanged). */
  renames: ReadonlyMap<string, RenameEntry>;
  /** A loose file's scanned imports and references (project-inferred.ts). */
  scans: ReadonlyMap<string, ScanEntry>;
  /** What was found of the type packages of loose files (nearest-types.ts). */
  types: KnownTypes;
  /** An upper bound on the heap it holds (`heapBound` of every entry). */
  bytes: number;
}
/**
 * One file's memo entry. Its strings are copies that share no memory with
 * the file's text (a scanned specifier is otherwise a slice that keeps the
 * whole text alive), so `bytes` bounds what the memo holds.
 */
interface MemoEntry {
  path: string;
  /** The file's content hash and whether it is an ES module. */
  key: string;
  /** `heapBound` of the entry and its map slot. */
  bytes: number;
}
type RenameEntry = MemoEntry & { result: Renamed | null };
type ScanEntry = MemoEntry & { scan: ImportScan };
/** A copy of a JSON value that shares no string with the original. */
const detached = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/**
 * An upper bound on the V8 heap a detached JSON value takes. A flat string
 * is a 16-byte header and one byte per character (two if any is outside
 * Latin-1), rounded up to 8; an array, a 48-byte header and a slot per
 * element; an object, a 32-byte header and 16 bytes per property (its names
 * are shared by every object JSON.parse makes); a number, a heap number.
 */
function heapBound(value: unknown): number {
  if (typeof value === "string") {
    const width = /[\u0100-\uffff]/.test(value) ? 2 : 1;
    return 16 + Math.ceil((value.length * width) / 8) * 8;
  }
  if (Array.isArray(value))
    return value.reduce<number>((sum, item) => sum + 8 + heapBound(item), 48);
  if (value !== null && typeof value === "object")
    return Object.values(value).reduce<number>(
      (sum, item) => sum + 16 + heapBound(item),
      32,
    );
  return 16;
}
/** A new memo entry, detached, with its bound (a map slot included). */
function memoEntry<T extends object>(
  path: string,
  key: string,
  value: T,
): MemoEntry & T {
  const entry = detached({ path, key, ...value, bytes: 0 });
  entry.bytes = 64 + heapBound(entry);
  return entry;
}

export interface ProjectModel {
  /** What the next model of these files may reuse (`ModelMemo`), when it
   * records one. */
  memo: ModelMemo | undefined;
  /** The parses a scoped run keeps for the next, if any (`KeptParses`). */
  keptParses: (most: number) => KeptParses | undefined;
  /** Whether it began with files parsed for the edit before. */
  beganWithKept: boolean;
  /** What its programs share, for a model after it (`scopedParses`). */
  readonly parses: SharedParses;
  dependencyLimit(group: ProjectGroup): boolean;
  /** Lets go of what is known of a project's programs, once it is analysed:
   * the names of all they loaded, and what they started from, which holds
   * every file another program parsed. */
  finished(group: ProjectGroup): void;
  /** The folders with a `node_modules`, from a checkout folder up. */
  packageFolders(directory: string): readonly string[];
  /** What a group's own program would ask names and type packages with. */
  asking(group: ProjectGroup): ts.CompilerHost;
  /** The characters of source a group's own files hold. */
  sourceSize(group: ProjectGroup): number;
  /** One group of several projects of the same settings, whose program
   * starts from what is known already (`SharedAnswers`). */
  sharedGroup(
    groups: readonly ProjectGroup[],
    answers: SharedAnswers,
  ): ProjectGroup;
  /** Lets a group's next program start from `answers`. */
  startFrom(group: ProjectGroup, answers: SharedAnswers): void;
  /** Lets the next program parse every file itself. */
  forgetParses(): void;
  /** Keeps the last program's parses for the programs that share `answers`. */
  keepParses(answers: SharedAnswers): void;
  groups: ProjectGroup[];
  manifests: readonly Manifest[];
  workspaceRoots: ReadonlySet<string>;
  workspaceBoundaries: ReadonlySet<string>;
  workspaceCatalogs: WorkspaceCatalogs;
  owner: Map<string, ProjectGroup>;
  /**
   * Files that two or more configs own equally (same containment, depth and
   * name preference). Each is analysed under every tied config and the link
   * results are merged without picking one.
   */
  ties: Map<string, ProjectGroup[]>;
  /** Files failed by a broken config or package manifest, with the cause. */
  failures: Map<string, string>;
  /** Same-length renames applied to each JS file's compiler text. */
  renames: Map<string, Renamed>;
  /** The renames another text of the file at `path` would get, and what each
   * occurrence of the names is, in order. */
  renamesOf: (path: string, text: string) => Renamed & { order: string };
  /** The program-wide fresh names used by every rename. */
  fresh: FreshNames;
  /** Files whose names cannot be renamed in place, with the cause. */
  renameErrors: Map<string, string>;
  /** What another model of these files need not work out again. */
  share: ModelShare;
  /** Whether a build config stated another source with a file's earlier text. */
  statedOtherwise(file: string, before: string): boolean;
  /** Files the compiler's parser could not parse, with the cause. */
  parseFailures: Map<string, string>;
  /**
   * Files with a syntax error (a TypeScript parser diagnostic, or heritage
   * grammar the parser accepts but that has no meaning): failed, served to
   * every program as absent. Their diagnostics, and whether the file was a
   * script (its top-level declarations would be globals).
   */
  syntaxFailures: Map<string, SyntaxFailure>;
  /**
   * Fails a file whose program reported syntactic diagnostics beyond the
   * parser's (TypeScript-only syntax in a JS file); every later program
   * serves it as absent.
   */
  failSyntax: (path: string, extra: readonly ts.Diagnostic[]) => boolean;
  /**
   * Readable files left out of every program because their project holds
   * more source than one program may (MAX_PROGRAM_SOURCE), with the reason.
   * They are also in `parseFailures`: served to every program as absent.
   */
  omitted: Map<string, string>;
  /**
   * Why this program did not load a checkout file: what it had loaded
   * already would pass MAX_PROGRAM_SOURCE (files it imports count, not only
   * its roots). Only in this program; the file's own project may still
   * read it.
   */
  refusedIn: (group: ProjectGroup, path: string) => string | undefined;
  /** The most characters of checkout source one program loads. */
  programCharacters: number;
  /** What a readable file declares beyond itself (`declaredGlobals`), cached. */
  declaredGlobals: (path: string) => ReturnType<typeof declaredGlobals>;
  /** Failed files a host was asked for (roots or imports): unseen declarations. */
  requested: (host: ts.CompilerHost) => ReadonlySet<string>;
  /** The file a name of a program stands for: with `preserveSymlinks` a
   * program knows a file by the links it was found through, and can know it by
   * its own name too. */
  realName: (group: ProjectGroup, name: string) => string;
  /** A compiler host over the snapshot. */
  host: (group: ProjectGroup) => ts.CompilerHost;
  unbuiltEntries: (
    host: ts.CompilerHost,
  ) => ReadonlyMap<ts.ResolvedModuleFull, UnbuiltEntry> | undefined;
  workspaceReason: (
    specifier: string,
    from: string,
    lookups: readonly string[],
    includeInstalled?: boolean,
  ) => string | undefined;
  workspaceBoundaryKnown: (from: string) => boolean;
  /** The source that an entry which is not there means (entry-sources.ts). */
  entrySource: (specifier: string, from: string) => string | undefined;
  isEntrySource: (path: string) => boolean;
  hasDenoImports: boolean;
  selectSpecifier: (
    specifier: string,
    from: string,
    literal?: ts.StringLiteralLike,
  ) => string | undefined;
  denoSelfExport: (
    literal: ts.StringLiteralLike,
    from: string,
  ) => string | undefined;
}

/**
 * The most source text (UTF-16 code units of the captured files it owns) one
 * compiler program is given. A program's memory grows with its source: one
 * over 150 million characters does not fit in Node's default heap. A
 * project with more has its largest files left out (failed, with the
 * reason) until the rest fits. A fixed number, so the outcome depends only
 * on the snapshot, never on the machine.
 */
export const MAX_PROGRAM_SOURCE = 50_000_000;

/** What one project model worked out from every file's text, handed to
 * another model of the same files. */
export interface ModelShare {
  fresh: FreshNames;
  renames: Map<string, Renamed>;
  renameErrors: Map<string, string>;
  /** The inferred projects of the files no config includes. */
  inferred: ReturnType<typeof inferredComponents>;
  /** The files each config's patterns match (`snapshotAccess`). */
  matched: Map<string, readonly string[]>;
  /** What each installed Node type package declares, by its entry file. */
  nodePackages: Map<string, NodeGlobals | undefined>;
  /** The type packages an inferred project loads, by its name, where its
   * nearest config names more than are loaded without it (`nearestTypes`). */
  outsideTypes: Map<string, OutsideTypes>;
}

/**
 * Builds the project model. A broken config or package manifest fails only the
 * files it could own (see `failures`); the model throws (a module-wide analysis
 * error) only when the compiler no longer exposes the file matcher, because then
 * no config's file list can be computed at all.
 */
export function projectModel(
  files: readonly GraphFile[],
  contexts: readonly ContextFile[],
  dependencies?: DependencyInputs,
  /** The program budget (MAX_PROGRAM_SOURCE; tests pass a small one). */
  budgetCharacters: number = MAX_PROGRAM_SOURCE,
  /**
   * What a model of these same files already worked out (a parallel analysis
   * worker gets its coordinator's), used instead of reading every text again.
   */
  shared?: ModelShare,
  /**
   * Record a memo for the next model of these files (`ModelMemo`), reusing
   * the entries of `previous` where their inputs are the same.
   */
  memo?: { previous: ModelMemo | undefined },
  /**
   * A scoped run in a session: the parses the last one kept, and that this
   * model records its own for the next (`KeptParses`). Or the parses of
   * another model of these files, which is not used again (`parsesAfter`).
   */
  scopedParses?: { kept: KeptParses | undefined } | { after: SharedParses },
  /** JS files' module names already read from these same texts, by path. */
  names?: ReadonlyMap<string, ModuleNames>,
): ProjectModel {
  const renamesMemo = new Map<string, RenameEntry>();
  const scansMemo = new Map<string, ScanEntry>();
  /** Each file's memo key: its content, and ES module or not. */
  const memoKeys = new Map<string, string>();
  const programBudget = { characters: budgetCharacters };
  const fs = createVirtualFileSystem();
  // Files a TypeScript or JavaScript config owns; set once ownership is known.
  // Deno selection runs only when programs are built, after that point.
  let configOwned: (path: string) => boolean = () => false;
  const denoManifests = new Map<string, Record<string, unknown> | undefined>();
  const deno = denoImports(contexts, (path) => configOwned(path), {
    manifests: denoManifests,
    hasSource: (path) => owner.has(path),
    ...(dependencies && {
      installedProvider: (directory: string, name: string) => {
        const found = installedProvider(dependencies, directory, name);
        return found.state === "present" ? found.path : undefined;
      },
      installedManifest: (directory: string) =>
        readDependency(dependencies, posix.join(directory, "package.json")),
    }),
  });
  const denoSelfExport = (literal: ts.StringLiteralLike, from: string) =>
    deno.active && denoImportSyntax(literal)
      ? deno.selfExport(literal.text, from)
      : undefined;
  for (const file of contexts) addVirtualFile(fs, file.path, file.text);
  const manifests: Manifest[] = [];
  /** Package directory -> why its manifest is unreadable. */
  const brokenManifests = new Map<string, string>();
  const packageDirectories: string[] = [];
  for (const file of contexts)
    if (posix.basename(file.path) === "package.json") {
      const directory = posix.dirname(file.path);
      packageDirectories.push(directory);
      if (deno.active) denoManifests.set(directory, undefined);
      let json: unknown;
      try {
        // A leading byte-order mark is not part of the JSON text (npm and
        // the compiler's own readers ignore it too).
        json = JSON.parse(file.text.replace(/^\uFEFF/, ""));
      } catch (error) {
        brokenManifests.set(
          directory,
          `Unreadable package manifest ${file.path}: ${(error as Error).message}`,
        );
        continue;
      }
      if (json === null || typeof json !== "object" || Array.isArray(json)) {
        brokenManifests.set(
          directory,
          `Unreadable package manifest ${file.path}: not an object`,
        );
        continue;
      }
      const manifest = {
        path: file.path,
        json: json as Record<string, unknown>,
      };
      manifests.push(manifest);
      if (deno.active && file.status === "clean")
        denoManifests.set(directory, manifest.json);
    }
  // JS files reach the compiler with locally bound require/module/exports
  // renamed (same length), so it never misreads them as CommonJS. Fresh names
  // are chosen once for the whole program, from every captured text.
  const fresh = shared?.fresh ?? freshNames(files.map((file) => file.text));
  const renames = new Map(shared?.renames);
  const renameErrors = new Map(shared?.renameErrors);
  const typeOf = (path: string) => {
    const manifest = manifests
      .filter((m) => underDirectory(path, posix.dirname(m.path)))
      .sort(
        (a, b) =>
          depthOf(posix.dirname(b.path)) - depthOf(posix.dirname(a.path)),
      )[0];
    return manifest?.json.type;
  };
  /** Whether a file's name or manifest says that it is an ES module. */
  const saidModule = (path: string) =>
    path.endsWith(".mjs") ||
    ((path.endsWith(".js") || path.endsWith(".jsx")) &&
      typeOf(path) === "module")
      ? true
      : undefined;
  const freshKey = JSON.stringify(fresh);
  // Entries computed with other fresh names are not reused.
  const previous =
    memo?.previous?.fresh === freshKey ? memo.previous : undefined;
  for (const file of files) {
    if (shared) {
      // A file with no rename kept its text.
      addVirtualFile(fs, file.path, renames.get(file.path)?.text ?? file.text);
      continue;
    }
    const esm = saidModule(file.path);
    const key = `${file.hash}|${esm === true}`;
    const kept = previous?.renames.get(file.path);
    const hit = kept?.key === key;
    if (hit && kept.result) statistics.modelMemo.renames++;
    const result = hit
      ? (kept.result ?? {
          text: file.text,
          renamed: [],
          uncertain: [],
          reasons: {},
          assumed: [],
        })
      : renameShadowed(file.path, file.text, fresh, {
          ...(esm ? { esm } : {}),
          known: names?.get(file.path),
        });
    if (!hit && names?.has(file.path)) statistics.outlinedNames++;
    if (memo) {
      memoKeys.set(file.path, key);
      const keeps =
        result.error || result.renamed.length || result.assumed.length;
      const entry = hit
        ? kept
        : memoEntry(file.path, key, {
            result: keeps ? { ...result, text: "" } : null,
          });
      // The renamed text is kept as it is (counted, not copied); a failed
      // rename keeps none, as the file's own text is used.
      if (!hit && entry.result && !result.error) {
        entry.result.text = result.text;
        entry.bytes += heapBound(result.text);
      }
      renamesMemo.set(entry.path, entry);
    }
    if (result.error) renameErrors.set(file.path, result.error);
    else if (result.renamed.length || result.assumed.length)
      renames.set(file.path, result);
    addVirtualFile(fs, file.path, result.error ? file.text : result.text);
  }
  const workspace = workspaceLinks(manifests, contexts, [
    ...brokenManifests.keys(),
  ]);
  for (const [link, target] of workspace.links) {
    const separation = link.lastIndexOf("node_modules/");
    const name = link.slice(separation + "node_modules/".length);
    let directory = link.slice(0, separation).replace(/\/$/, "") || ".";
    const supplied = () =>
      dependencies !== undefined &&
      dependencyDirectoryExists(
        dependencies,
        posix.join(directory, "node_modules", name),
      );
    // An install can override a declared workspace dependency, including
    // through a hoisted copy. Keep synthetic links only for absent packages.
    while (directory !== "." && !supplied())
      directory = posix.dirname(directory);
    if (!supplied())
      linkVirtualPackage(
        fs,
        toVirtual(link),
        target === "." ? "/" : toVirtual(target),
      );
  }
  const matched = new Map(shared?.matched);
  const access = snapshotAccess(fs, dependencies, matched);
  const { physicalWorkspace } = access;
  const { groups, parsedConfigs, emitConfigs, claimed, extended, referenced } =
    readConfigs(files, contexts, fs, access);
  const sharedBase = sharedBaseRule(files, contexts, extended, referenced);
  const owner = new Map<string, ProjectGroup>();
  const ties = new Map<string, ProjectGroup[]>();
  const failures = new Map<string, string>();
  /** Files no config includes, split into inferred projects below. */
  const loose: string[] = [];
  for (const file of [...files].sort((a, b) => compare(a.path, b.path))) {
    // Ownership: a config whose directory contains the file, then the nearest
    // (deepest) directory, then tsconfig.json over jsconfig.json over other
    // names. Path order only orders configs that are still equal; those are a
    // genuine tie, analysed under each (see ties).
    const rank = (group: ProjectGroup) => {
      const directory = posix.dirname(group.config!);
      return [
        underDirectory(file.path, directory) ? 0 : 1,
        -depthOf(directory),
        configPreference(group.config!),
      ];
    };
    const including = claimed.get(file.path) ?? [];
    const projects = including.filter((group) => !sharedBase(group));
    const candidates = (projects.length ? projects : including).sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      return (
        x[0]! - y[0]! ||
        x[1]! - y[1]! ||
        x[2]! - y[2]! ||
        compare(a.config!, b.config!)
      );
    });
    const top = candidates[0] && rank(candidates[0]).join();
    const tied = candidates.filter((group) => rank(group).join() === top);
    const group = candidates[0];
    // The nearest package manifest governs a file; a broken one fails just its package.
    const manifest = packageDirectories
      .filter((directory) => underDirectory(file.path, directory))
      .sort((a, b) => depthOf(b) - depthOf(a))[0];
    const failure =
      renameErrors.get(file.path) ??
      tied.find((candidate) => candidate.failure)?.failure ??
      group?.failure ??
      (manifest === undefined ? undefined : brokenManifests.get(manifest));
    if (failure) failures.set(file.path, failure);
    if (!group) {
      loose.push(file.path);
      continue;
    }
    owner.set(file.path, group);
    if (failure) continue;
    if (tied.length > 1) {
      ties.set(file.path, tied);
      for (const candidate of tied) candidate.roots.push(toVirtual(file.path));
    } else group.roots.push(toVirtual(file.path));
  }
  /** A loose file's import scan: reused when its memo key is the same. */
  const scanOf = (path: string): ImportScan | undefined => {
    const text = fs.files.get(toVirtual(path));
    if (text === undefined) return undefined;
    const key = memoKeys.get(path);
    if (key === undefined) return scanImports(text);
    const kept = previous?.scans.get(path);
    if (kept?.key === key) {
      statistics.modelMemo.scans++;
      scansMemo.set(kept.path, kept);
      return kept.scan;
    }
    const entry = memoEntry(path, key, { scan: scanImports(text) });
    scansMemo.set(entry.path, entry);
    return entry.scan;
  };
  const inferred =
    shared?.inferred ??
    inferredComponents(
      loose,
      packageDirectories,
      scanOf,
      forced(INFERRED),
      access,
    );
  for (const { directory, paths } of inferred) {
    const group: ProjectGroup = {
      config: null,
      directory,
      name: `(inferred) ${paths[0]}`,
      options: forced(INFERRED),
      roots: [],
      limitations: [],
      absentBases: [],
      notes: [],
    };
    for (const path of paths) {
      owner.set(path, group);
      if (!failures.has(path)) group.roots.push(toVirtual(path));
    }
    groups.push(group);
  }
  configOwned = (path) => {
    const group = owner.get(path);
    return group !== undefined && group.config !== null;
  };
  const nodePackages = new Map(shared?.nodePackages);
  const declarations = {
    fileExists: access.fileExists,
    readFile: access.readFile,
    directoryExists: access.directoryExists,
    getDirectories: access.getDirectories,
    realpath: access.real,
  };
  const parse = declarationParses(declarations);
  if (dependencies) {
    // Node's own declarations, for a program that shows Node evidence
    // without them (extract-checked.ts): one read per installed package.
    const nodeGlobals = new Map<string, NodeGlobals | undefined>();
    for (const group of groups) {
      if (!group.roots.length) continue;
      const directory = posix.join("/", group.directory);
      if (!nodeGlobals.has(directory))
        nodeGlobals.set(
          directory,
          readNodeGlobals(declarations, directory, nodePackages, parse),
        );
      const found = nodeGlobals.get(directory);
      if (found) group.nodeGlobals = found;
    }
  }
  if (dependencies)
    for (const group of groups) {
      if (group.explicitTypes || group.options.typeRoots || !group.roots.length)
        continue;
      for (
        let directory = group.directory;
        ;
        directory = posix.dirname(directory)
      ) {
        if (
          dependencyDirectoryExists(
            dependencies,
            posix.join(directory, "node_modules/@types"),
          )
        ) {
          delete group.options.types;
          break;
        }
        if (directory === ".") break;
      }
    }
  const budgets = new WeakMap<
    ProjectGroup,
    { bytes: number; names: Set<string>; limited: boolean }
  >();
  const parseFailures = new Map<string, string>();
  const originals = new Map(files.map((file) => [file.path, file.text]));
  // A project with more source than one program may hold: its largest
  // files (then path order) are left out until the rest fits.
  const omitted = new Map<string, string>();
  for (const group of groups) {
    const size = (root: string) => originals.get(root.slice(1))?.length ?? 0;
    let total = group.roots.reduce((sum, root) => sum + size(root), 0);
    if (total <= programBudget.characters) continue;
    const whole = total;
    const largest = [...group.roots].sort(
      (a, b) => size(b) - size(a) || compare(a, b),
    );
    for (const root of largest) {
      if (total <= programBudget.characters) break;
      const path = root.slice(1);
      total -= size(root);
      if (omitted.has(path)) continue;
      const message = `Not analysed: its TypeScript project (${group.config ?? "the files no tsconfig or jsconfig includes"}) holds ${grouped(whole)} characters of source, more than one compiler program is given (${grouped(programBudget.characters)}); its largest files, this one (${grouped(size(root))} characters) among them, are left out until the rest fits`;
      omitted.set(path, message);
      parseFailures.set(path, message);
    }
  }
  const globalsCache = new Map<string, ReturnType<typeof declaredGlobals>>();
  const syntaxFailures = new Map<string, SyntaxFailure>();
  const asked = new WeakMap<ts.CompilerHost, Set<string>>();
  const entries = workspaceEntries(manifests, emitConfigs, fs.files, originals);
  const builds = buildSources(manifests, originals, entries.emittedFrom);
  const meant = entrySources(manifests, originals);
  const redirects = new WeakMap<
    ts.CompilerHost,
    Map<ts.ResolvedModuleFull, UnbuiltEntry>
  >();
  /** Checkout source each program has loaded, and the files it refused. */
  const loads = new WeakMap<ProjectGroup, ProgramLoad>();
  const loadOf = (group: ProjectGroup) => {
    let load = loads.get(group);
    if (!load) {
      load = { characters: 0, names: new Set(), refused: new Map() };
      loads.set(group, load);
    }
    return load;
  };
  const state: HostState = {
    fs,
    access,
    dependencies,
    deno,
    denoSelfExport,
    workspace,
    entries,
    namedSource: namedSources(parsedConfigs, manifests, originals),
    builds,
    parsedConfigs,
    originals,
    programBudget,
    budgets,
    loadOf,
    parseFailures,
    syntaxFailures,
    parses:
      scopedParses && "after" in scopedParses
        ? parsesAfter(scopedParses.after)
        : sharedParses(scopedParses?.kept, scopedParses !== undefined),
    names: knownNames(),
    libraries: libraryResolutions(),
    asked,
    redirects,
    answers: new WeakMap(),
  };
  const knownTypes: KnownTypes = new Map(previous?.types);
  const outsideTypes =
    shared?.outsideTypes ??
    (dependencies
      ? nearestTypes(
          groups,
          {
            ...declarations,
            parse,
            asking: (group) => askingHost(state, group),
          },
          knownTypes,
        )
      : new Map<string, OutsideTypes>());
  for (const group of groups) {
    const outside = group.name && outsideTypes.get(group.name);
    if (!outside) continue;
    group.options.types = [...outside.types];
    group.added = outside.added;
  }
  const packageFolders = new Map<string, readonly string[]>();
  const host = (group: ProjectGroup): ts.CompilerHost =>
    createHost(state, group);
  // The memo's own objects and its maps' tables: a fixed 64 KiB.
  let memoBytes = 64 * 1024 + heapBound(freshKey);
  for (const entry of renamesMemo.values()) memoBytes += entry.bytes;
  for (const entry of scansMemo.values()) memoBytes += entry.bytes;
  for (const [key, answers] of knownTypes)
    memoBytes += heapBound([key, answers.map((answer) => [...answer])]);
  return {
    keptParses: (most) => keptParses(state.parses, most),
    beganWithKept: state.parses.kept.size > 0,
    parses: state.parses,
    memo: memo && {
      fresh: detached(freshKey),
      renames: renamesMemo,
      scans: scansMemo,
      types: knownTypes,
      bytes: memoBytes,
    },
    dependencyLimit: (group) => budgets.get(group)?.limited ?? false,
    finished(group) {
      budgets.delete(group);
      loads.delete(group);
      state.answers.delete(group);
    },
    realName: (group, name) =>
      group.options.preserveSymlinks ? access.real(name) : name,
    asking: (group) => askingHost(state, group),
    packageFolders(directory) {
      const known = packageFolders.get(directory);
      if (known) return known;
      const above =
        directory === "." ? [] : this.packageFolders(posix.dirname(directory));
      const found = access.directoryExists(
        posix.join("/", directory, "node_modules"),
      )
        ? [directory, ...above]
        : above;
      packageFolders.set(directory, found);
      return found;
    },
    sourceSize: (group) =>
      group.roots.reduce(
        (sum, root) => sum + (originals.get(root.slice(1))?.length ?? 0),
        0,
      ),
    sharedGroup(shared, answers) {
      const group: ProjectGroup = {
        ...shared[0]!,
        roots: [...new Set(shared.flatMap(({ roots }) => roots))],
      };
      state.answers.set(group, answers);
      return group;
    },
    startFrom: (group, answers) => void state.answers.set(group, answers),
    forgetParses: () => forgetParses(state.parses),
    keepParses(answers) {
      answers.parses = state.parses.current;
    },
    groups,
    manifests,
    workspaceRoots: new Set(workspace.links.values()),
    workspaceBoundaries: workspace.boundaries,
    workspaceCatalogs: workspace.catalogs,
    statedOtherwise: builds.statedOtherwise,
    hasDenoImports: deno.active,
    selectSpecifier(specifier, from, literal) {
      const selected = deno.select(specifier, from);
      if (selected !== undefined || !literal) return selected;
      const target = denoSelfExport(literal, from);
      if (target === undefined) return undefined;
      const path = posix.relative(posix.dirname(from), target);
      return relativeSpecifier(path) ? path : "./" + path;
    },
    denoSelfExport,
    owner,
    ties,
    failures,
    renames,
    renamesOf(path, text) {
      const esm = saidModule(path);
      const kind = esm ? { esm } : {};
      const renamed = renameShadowed(path, text, fresh, kind);
      const order =
        renamed.error !== undefined || !mayMention(path, text)
          ? []
          : classify(path, text, kind).map(
              ({ name, classification, reason, assumed }) =>
                [name, classification, reason, assumed].join(),
            );
      return { ...renamed, order: order.join(" ") };
    },
    fresh,
    renameErrors,
    share: {
      fresh,
      renames,
      renameErrors,
      inferred,
      matched,
      nodePackages,
      outsideTypes,
    },
    parseFailures,
    syntaxFailures,
    requested: (host) => asked.get(host) ?? new Set(),
    programCharacters: programBudget.characters,
    omitted,
    refusedIn: (group, path) => loads.get(group)?.refused.get(path),
    declaredGlobals: (path) => {
      let globals = globalsCache.get(path);
      if (!globals) {
        globals = declaredGlobals(path, originals.get(path) ?? "");
        globalsCache.set(path, globals);
      }
      return globals;
    },
    failSyntax: (path, extra) => {
      if (syntaxFailures.has(path)) return false;
      const failure = syntaxFailure(path, originals.get(path) ?? "", extra);
      if (!failure) return false;
      syntaxFailures.set(path, failure);
      parseFailures.set(
        path,
        "This file has a syntax error: it is not valid code",
      );
      return true;
    },
    host,
    unbuiltEntries: (host) => redirects.get(host),
    workspaceReason(specifier, from, lookups, includeInstalled = true) {
      const route = workspaceRoute(
        fs,
        specifier,
        from,
        includeInstalled ? physicalWorkspace : () => undefined,
      );
      if (!route) return undefined;
      const missingOutput = lookups.some((lookup) => {
        const output = workspaceOutput(lookup, route);
        if (!output || fs.files.has(output)) return false;
        for (
          let dir = posix.dirname(output);
          dir !== route.target && dir !== "/";
          dir = posix.dirname(dir)
        )
          if (fs.outputs.has(dir)) return true;
        return false;
      });
      const stated = builds.reason(route.target);
      if (stated) return stated;
      return missingOutput
        ? "workspace-build-output-missing"
        : "workspace-entry-unavailable";
    },
    entrySource: (specifier, from) => {
      const route = workspaceRoute(fs, specifier, from, physicalWorkspace);
      const name = route?.link.slice(
        route.link.lastIndexOf("node_modules/") + 13,
      );
      return route && name !== undefined
        ? meant.sourceOf(route.target, specifier.slice(name.length))
        : undefined;
    },
    isEntrySource: meant.isMeant,
    workspaceBoundaryKnown: (from) => {
      for (const root of workspace.incompleteRoots)
        if (underDirectory(from, root)) return false;
      return true;
    },
  };
}
