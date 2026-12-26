// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import {
  type DependencyInputs,
  readDependency,
} from "../../dependency-inputs.js";
import type { denoImports } from "./deno.js";
import type { KnownNames } from "./known-names.js";
import type { workspaceLinks } from "./workspace.js";
import type { UnbuiltEntry, workspaceEntries } from "./workspace-entries.js";
import type { buildSources } from "./workspace-entries-build.js";
import type { namedSources } from "./workspace-entries-named.js";
import type { ProjectGroup } from "./project.js";
import {
  realVirtualPath,
  type SnapshotAccess,
  type VirtualFileSystem,
} from "./project-files.js";
import { grouped, LIB_ROOT, libFile } from "./project-paths.js";
import { parseWithinLimit } from "./nesting-limit.js";
import {
  beginProgram,
  keepParse,
  optionsKey,
  parseKey,
  reuseParse,
  sharedLibraryResolution,
  sourceKey,
  type LibraryResolutions,
  type SharedParses,
} from "./project-parses.js";
import {
  installResolvers,
  rememberResolutions,
  resolversOf,
  type ResolutionMemo,
} from "./project-resolution.js";
import {
  heritageErrors,
  syntaxFailure,
  type SyntaxFailure,
} from "./project-syntax.js";

/** How a program's refusal of a checkout file at its source budget begins
 * (the failure the file gets there): it depends on what else the program
 * loaded, which an edit elsewhere can change (analysis-scoped.ts). */
export const PROGRAM_REFUSAL = "Not analysed here: the TypeScript program of";

/** Checkout source a program has loaded, and the files it refused. */
export interface ProgramLoad {
  characters: number;
  names: Set<string>;
  refused: Map<string, string>;
}

/** How an installed declaration file is parsed: with no nodes for its comments,
 * half of its text, which say nothing the compiler asks it for. */
const withoutComments = (
  parse: ts.ScriptTarget | ts.CreateSourceFileOptions,
): ts.CreateSourceFileOptions => ({
  ...(typeof parse === "object" ? parse : { languageVersion: parse }),
  jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
});

/**
 * What a program of several projects parsed and resolved, for the programs
 * built from the same projects after it (shared-projects.ts): their files
 * and settings are the same, so their answers are.
 */
export interface SharedAnswers {
  parses: SharedParses["previous"] | undefined;
  readonly resolutions: ResolutionMemo;
  /** The unbuilt entries its resolutions were led to. */
  readonly redirects: Map<ts.ResolvedModuleFull, UnbuiltEntry>;
}
export const sharedAnswers = (): SharedAnswers => ({
  parses: undefined,
  resolutions: { modules: new Map(), types: new Map() },
  redirects: new Map(),
});
/** `answers` but for what these files' names resolved to. */
export function answersWithout(
  { parses, resolutions, redirects }: SharedAnswers,
  files: readonly string[],
): SharedAnswers {
  const modules = new Map(resolutions.modules);
  const types = new Map(resolutions.types);
  for (const file of files) {
    modules.delete(file);
    types.delete(file);
  }
  return {
    parses,
    resolutions: { modules, types },
    redirects: new Map(redirects),
  };
}

/** The model state every compiler host reads and records into. */
export interface HostState {
  fs: VirtualFileSystem;
  access: SnapshotAccess;
  dependencies: DependencyInputs | undefined;
  deno: ReturnType<typeof denoImports>;
  denoSelfExport: (
    literal: ts.StringLiteralLike,
    from: string,
  ) => string | undefined;
  workspace: ReturnType<typeof workspaceLinks>;
  entries: ReturnType<typeof workspaceEntries>;
  namedSource: ReturnType<typeof namedSources>;
  builds: ReturnType<typeof buildSources>;
  parsedConfigs: Map<string, ts.ParsedCommandLine>;
  originals: ReadonlyMap<string, string>;
  programBudget: { characters: number };
  budgets: WeakMap<
    ProjectGroup,
    { bytes: number; names: Set<string>; limited: boolean }
  >;
  loadOf: (group: ProjectGroup) => ProgramLoad;
  parseFailures: Map<string, string>;
  syntaxFailures: Map<string, SyntaxFailure>;
  /** Parsed files the next project's program may reuse. */
  parses: SharedParses;
  /** Where module names lead, for every program of the analysis. */
  names: KnownNames;
  /** Library resolutions every program of the analysis shares. */
  libraries: LibraryResolutions;
  asked: WeakMap<ts.CompilerHost, Set<string>>;
  redirects: WeakMap<ts.CompilerHost, Map<ts.ResolvedModuleFull, UnbuiltEntry>>;
  /** The answers a group's program starts from, of a group that shares. */
  answers: WeakMap<ProjectGroup, SharedAnswers>;
}

/** What every host over the snapshot looks files up with. */
export function lookupHost({ access }: HostState) {
  const { real, fileExists, readFile, directoryExists } = access;
  return {
    useCaseSensitiveFileNames: () => true,
    fileExists: (name: string) =>
      name.startsWith(LIB_ROOT + "/")
        ? libFile(name) !== undefined
        : fileExists(name),
    readFile: (name: string) =>
      name.startsWith(LIB_ROOT + "/") ? libFile(name)?.text : readFile(name),
    directoryExists: (name: string) =>
      name === LIB_ROOT || directoryExists(name),
    getDirectories: access.getDirectories,
    realpath: real,
  };
}

/** What a project's own program would ask names and type packages with. */
export function askingHost(
  state: HostState,
  group: ProjectGroup,
): ts.CompilerHost {
  const created = {
    ...lookupHost(state),
    getCurrentDirectory: () => posix.join("/", group.directory),
    getCanonicalFileName: (name: string) => name,
  } as unknown as ts.CompilerHost;
  installResolvers(state, created, group);
  return Object.assign(created, resolversOf(created, group));
}

/** A compiler host over the snapshot. */
export function createHost(
  state: HostState,
  group: ProjectGroup,
): ts.CompilerHost {
  const {
    fs,
    dependencies,
    parsedConfigs,
    originals,
    programBudget,
    budgets,
    loadOf,
    parseFailures: failures,
    syntaxFailures,
    parses,
    asked,
  } = state;
  const { real, declarationPath, dependencyPath, parseHost } = state.access;
  const load = loadOf(group);
  const budget = budgets.get(group) ?? {
    bytes: 0,
    names: new Set<string>(),
    limited: false,
  };
  budgets.set(group, budget);
  const sources = new Map<string, ts.SourceFile>();
  beginProgram(parses, group);
  const answers = state.answers.get(group);
  if (answers?.parses) parses.previous = answers.parses;
  const options = optionsKey(group);
  const requested = new Set<string>();
  const created: ts.CompilerHost & {
    useSourceOfProjectReferenceRedirect: () => boolean;
  } = {
    useSourceOfProjectReferenceRedirect: () => true,
    getSourceFile(name, languageVersion) {
      if (name.startsWith(LIB_ROOT + "/")) return libFile(name);
      const path = real(name);
      const captured = fs.files.get(path);
      const at = sourceKey(name, languageVersion);
      if (captured === undefined && dependencies && declarationPath(name)) {
        const cached = sources.get(at);
        if (cached) return cached;
        if (budget.limited) return undefined;
        const text = readDependency(dependencies, dependencyPath(name));
        if (text === undefined) return undefined;
        if (!budget.names.has(path)) {
          budget.names.add(path);
          budget.bytes += Buffer.byteLength(text);
          if (budget.bytes > 32 * 1024 * 1024 || budget.names.size > 8_000) {
            budget.limited = true;
            return undefined;
          }
        }
        const key =
          options && parseKey(options, languageVersion, declarationPath(name));
        const reused = key ? reuseParse(parses, name, key, text) : undefined;
        if (reused) {
          sources.set(at, reused);
          return reused;
        }
        // As an unreadable dependency file: absent, when it nests past
        // this index's limit (nesting-limit.ts).
        const parsed = parseWithinLimit(
          name,
          text,
          withoutComments(languageVersion),
          true,
        );
        if ("failure" in parsed) return undefined;
        const source = parsed.source;
        if (
          (source as ts.SourceFile & { parseDiagnostics?: unknown[] })
            .parseDiagnostics?.length
        )
          return undefined;
        sources.set(at, source);
        if (key) keepParse(parses, name, key, text, source);
        return source;
      }
      const text = captured;
      if (text === undefined) return undefined;
      // A file the parser or binder could not handle, or with a syntax
      // error, stays out of every program: it is absent, not empty.
      if (failures.has(path.slice(1))) {
        requested.add(path.slice(1));
        return undefined;
      }
      // The program's budget counts every checkout file it loads, in the
      // order the compiler asks for them; installed declarations have
      // their own budget (above).
      {
        const relative = path.slice(1);
        const size = originals.get(relative)?.length;
        if (size !== undefined && !load.names.has(relative)) {
          if (
            load.refused.has(relative) ||
            load.characters + size > programBudget.characters
          ) {
            if (!load.refused.has(relative))
              load.refused.set(
                relative,
                `${PROGRAM_REFUSAL} ${group.config ?? "the files no tsconfig or jsconfig includes"} would load more than ${grouped(programBudget.characters)} characters of checkout source with this file (${grouped(size)} characters); files past that bound, in the order the compiler loads them, are left out of it`,
              );
            requested.add(relative);
            return undefined;
          }
          load.characters += size;
          load.names.add(relative);
        }
      }
      const key =
        options && parseKey(options, languageVersion, declarationPath(name));
      let file =
        sources.get(at) ??
        (key ? reuseParse(parses, name, key, text) : undefined);
      if (!file) {
        // Each file parses in its own guard, and past this index's nesting
        // limit (or out of stack while parsing) fails before anything else
        // reads its tree, the same on every run (nesting-limit.ts).
        let parsed: ReturnType<typeof parseWithinLimit>;
        try {
          parsed = parseWithinLimit(path, text, languageVersion, true);
        } catch (error) {
          failures.set(
            path.slice(1),
            `The TypeScript parser threw on this file: ${error instanceof Error ? error.message : String(error)}`,
          );
          requested.add(path.slice(1));
          return undefined;
        }
        if ("failure" in parsed) {
          failures.set(path.slice(1), parsed.failure);
          requested.add(path.slice(1));
          return undefined;
        }
        file = parsed.source;
        // A file that cannot be read is not valid code: it has failed.
        const relative = path.slice(1);
        const errors =
          ((file as ts.SourceFile & { parseDiagnostics?: unknown[] })
            .parseDiagnostics?.length ?? 0) > 0 ||
          heritageErrors(file).length > 0;
        const failure = errors
          ? syntaxFailure(relative, originals.get(relative) ?? text)
          : undefined;
        if (failure) {
          syntaxFailures.set(relative, failure);
          failures.set(
            relative,
            "This file has a syntax error: it is not valid code",
          );
          requested.add(relative);
          return undefined;
        }
        if (key) keepParse(parses, name, key, text, file);
      }
      sources.set(at, file);
      return file;
    },
    getDefaultLibLocation: () => LIB_ROOT,
    getDefaultLibFileName: (options) =>
      `${LIB_ROOT}/${ts.getDefaultLibFileName(options)}`,
    writeFile() {
      throw Error("The snapshot compiler host never writes");
    },
    getCurrentDirectory: () => posix.join("/", group.directory),
    getCanonicalFileName: (name) => name,
    getNewLine: () => "\n",
    ...lookupHost(state),
    readDirectory: (...args) => [...parseHost.readDirectory(...args)],
    getParsedCommandLine(name) {
      const parsed = parsedConfigs.get(realVirtualPath(fs, name));
      return parsed;
    },
  };
  // An internal host hook: the compiler resolves `lib` replacement packages
  // through it when it is present.
  (created as { resolveLibrary?: unknown }).resolveLibrary =
    sharedLibraryResolution(state.libraries, created);
  if (answers) state.redirects.set(created, answers.redirects);
  installResolvers(state, created, group);
  if (answers) rememberResolutions(answers.resolutions, created, group);
  asked.set(created, requested);
  return created;
}
