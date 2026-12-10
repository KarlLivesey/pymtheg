// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import {
  type DependencyInputs,
  dependencyDirectories,
  readDependency,
} from "../../dependency-inputs.js";
import type { denoImports } from "./deno.js";
import type { workspaceLinks } from "./workspace.js";
import type { UnbuiltEntry, workspaceEntries } from "./workspace-entries.js";
import type { HostVariant, ProjectGroup } from "./project.js";
import {
  realVirtualPath,
  type SnapshotAccess,
  type VirtualFileSystem,
  virtualEntries,
} from "./project-files.js";
import { grouped, LIB_ROOT, libFile, toVirtual } from "./project-paths.js";
import {
  BRACKET_LIMIT,
  bracketDepth,
  nestingFailure,
  TREE_LIMIT,
  treeDepth,
} from "./nesting-limit.js";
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
import { installResolvers } from "./project-resolution.js";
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
  parsedConfigs: Map<string, ts.ParsedCommandLine>;
  originals: ReadonlyMap<string, string>;
  programBudget: { characters: number };
  budgets: Map<
    ProjectGroup,
    { bytes: number; names: Set<string>; limited: boolean }
  >;
  loadOf: (group: ProjectGroup) => ProgramLoad;
  parseFailures: Map<string, string>;
  syntaxFailures: Map<string, SyntaxFailure>;
  caches: WeakMap<ts.CompilerHost, Map<string, ts.SourceFile>>;
  /** Parsed files the next project's program may reuse. */
  parses: SharedParses;
  /** Library resolutions every program of the analysis shares. */
  libraries: LibraryResolutions;
  asked: WeakMap<ts.CompilerHost, Set<string>>;
  redirects: WeakMap<ts.CompilerHost, Map<ts.ResolvedModuleFull, UnbuiltEntry>>;
}

/** A compiler host over the snapshot; a variant replaces some files' text. */
export function createHost(
  state: HostState,
  group: ProjectGroup,
  variant?: HostVariant,
): ts.CompilerHost {
  const {
    fs,
    dependencies,
    parsedConfigs,
    entries,
    originals,
    programBudget,
    budgets,
    loadOf,
    parseFailures,
    syntaxFailures,
    caches,
    asked,
  } = state;
  const {
    real,
    fileExists,
    readFile,
    directoryExists,
    declarationPath,
    dependencyPath,
    parseHost,
  } = state.access;
  const load = loadOf(group);
  const budget = budgets.get(group) ?? {
    bytes: 0,
    names: new Set<string>(),
    limited: false,
  };
  budgets.set(group, budget);
  const sources = new Map<string, ts.SourceFile>();
  const failures = variant?.failures ?? parseFailures;
  const shared = variant?.sharedSources;
  // Only a project's own program shares parses with the next project's.
  const parses = variant ? undefined : state.parses;
  if (parses) beginProgram(parses, group);
  const options = parses && optionsKey(group);
  const requested = new Set<string>();
  const created: ts.CompilerHost & {
    useSourceOfProjectReferenceRedirect: () => boolean;
  } = {
    useSourceOfProjectReferenceRedirect: () => true,
    getSourceFile(name, languageVersion) {
      if (name.startsWith(LIB_ROOT + "/")) return libFile(name);
      const path = real(name);
      const override = variant?.texts.get(path.slice(1));
      const captured = override ?? fs.files.get(path);
      const at = sourceKey(name, languageVersion);
      if (captured === undefined && dependencies && declarationPath(name)) {
        const cached = sources.get(at) ?? shared?.get(at);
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
        const key = options && parseKey(options, languageVersion);
        const reused =
          parses && key ? reuseParse(parses, name, key, text) : undefined;
        if (reused) {
          sources.set(at, reused);
          return reused;
        }
        const source = ts.createSourceFile(name, text, languageVersion, true);
        if (
          (source as ts.SourceFile & { parseDiagnostics?: unknown[] })
            .parseDiagnostics?.length
        )
          return undefined;
        sources.set(at, source);
        if (parses && key) keepParse(parses, name, key, text, source);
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
      // An unchanged file reuses the base host's parse (and binding).
      const key = options && parseKey(options, languageVersion);
      let file =
        sources.get(at) ??
        (override === undefined ? shared?.get(at) : undefined) ??
        (parses && key ? reuseParse(parses, name, key, text) : undefined);
      if (!file) {
        // Nesting past this index's limits fails the file before the
        // compiler reads it, the same on every run (nesting-limit.ts).
        // The compiler reads every file but TypeScript's own with JSX.
        const brackets = bracketDepth(
          text,
          typeof languageVersion === "object"
            ? languageVersion.languageVersion
            : languageVersion,
          !/\.[cm]?ts$/i.test(path),
        );
        if (brackets > BRACKET_LIMIT) {
          failures.set(
            path.slice(1),
            nestingFailure("brackets", brackets, BRACKET_LIMIT),
          );
          requested.add(path.slice(1));
          return undefined;
        }
        // Each file parses in its own guard: a parser stack overflow (e.g.
        // thousands of nested parentheses) fails that file only.
        try {
          file = ts.createSourceFile(path, text, languageVersion, true);
        } catch (error) {
          failures.set(
            path.slice(1),
            error instanceof RangeError && /call stack/i.test(error.message)
              ? "The TypeScript parser exhausted its stack on this file"
              : `The TypeScript parser threw on this file: ${error instanceof Error ? error.message : String(error)}`,
          );
          requested.add(path.slice(1));
          return undefined;
        }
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
        const depth = treeDepth(file);
        if (depth > TREE_LIMIT) {
          failures.set(
            relative,
            nestingFailure("its syntax", depth, TREE_LIMIT),
          );
          requested.add(relative);
          return undefined;
        }
        if (parses && key) keepParse(parses, name, key, text, file);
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
    getCurrentDirectory: () =>
      group.config ? posix.dirname(toVirtual(group.config)) : "/",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) =>
      name.startsWith(LIB_ROOT + "/")
        ? libFile(name) !== undefined
        : fileExists(name),
    readFile: (name) =>
      name.startsWith(LIB_ROOT + "/") ? libFile(name)?.text : readFile(name),
    directoryExists: (name) => name === LIB_ROOT || directoryExists(name),
    getDirectories: (name) => {
      const captured = virtualEntries(
        fs,
        realVirtualPath(fs, name),
      ).directories;
      const installed = dependencies
        ? dependencyDirectories(dependencies, dependencyPath(name))
        : [];
      return installed.length
        ? [...new Set([...captured, ...installed])]
        : captured;
    },
    readDirectory: (...args) => [...parseHost.readDirectory(...args)],
    getParsedCommandLine(name) {
      const parsed = parsedConfigs.get(realVirtualPath(fs, name));
      return parsed && entries.forReference(parsed);
    },
    realpath: real,
  };
  // An internal host hook: the compiler resolves `lib` replacement packages
  // through it when it is present.
  (created as { resolveLibrary?: unknown }).resolveLibrary =
    sharedLibraryResolution(state.libraries, created);
  installResolvers(state, created, group, variant);
  caches.set(created, sources);
  asked.set(created, requested);
  return created;
}
