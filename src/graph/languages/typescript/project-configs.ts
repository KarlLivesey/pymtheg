// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { isStackLimit } from "./nesting-limit.js";
import { compare } from "../../identity.js";
import type { ContextFile, GraphFile } from "../../types.js";
import type { ProjectGroup } from "./project.js";
import {
  type SnapshotAccess,
  type VirtualFileSystem,
  virtualFileExists,
} from "./project-files.js";
import {
  fromVirtual,
  hasNodeModulesSegment,
  isContextPath,
  relativeSpecifier,
  toVirtual,
  underDirectory,
} from "./project-paths.js";

export const INFERRED: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  allowJs: true,
  allowImportingTsExtensions: true,
  resolveJsonModule: false,
};

/** Settings that nobody says, where a base that could say them is not there:
 * as for files without a config. The compiler's own defaults find packages in
 * the oldest way, which no base would leave (a quarter of the calls of a
 * project went to a wrong place). */
function fillUnsaid(options: ts.CompilerOptions) {
  const { module, moduleResolution } = options;
  for (const [name, value] of Object.entries(INFERRED)) options[name] ??= value;
  // Said for another kind of module, that one's own way of finding them stands.
  if (
    moduleResolution === undefined &&
    module !== undefined &&
    (module < ts.ModuleKind.ES2015 || module > ts.ModuleKind.ESNext)
  )
    delete options.moduleResolution;
  if (!options.lib && !options.noLib) options.lib = ["lib.esnext.full.d.ts"];
}

/** Options the snapshot analysis always overrides; recorded in the change note. */
export function forced(
  options: ts.CompilerOptions,
  scopedEmit = false,
): ts.CompilerOptions {
  const result: ts.CompilerOptions = {
    ...options,
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
    // The host still excludes installed node_modules. Explicit local type
    // roots can supply declarations from the captured snapshot.
    ...(!options.types && !options.typeRoots ? { types: [] } : {}),
    maxNodeModuleJsDepth: 0,
  };
  for (const key of [
    "composite",
    "incremental",
    "tsBuildInfoFile",
    "plugins",
    "outFile",
    "build",
  ])
    delete result[key];
  // TypeScript maps a package's own imports and exports back to source.
  // Composite projects default to the config directory. Preserve that fixed
  // root even though analysis turns off composite builds. Never infer a root
  // from the set of files currently being analysed.
  const rootDir =
    options.rootDir ??
    (options.composite && typeof options.configFilePath === "string"
      ? posix.dirname(options.configFilePath)
      : undefined);
  const config = Object.getOwnPropertyDescriptor(options, "configFile");
  if (
    scopedEmit &&
    config &&
    rootDir &&
    (options.outDir || options.declarationDir) &&
    !options.outFile
  ) {
    result.rootDir = rootDir;
    // The non-enumerable config file limits lookup to its own package.
    Object.defineProperty(result, "configFile", config);
  } else {
    delete result.rootDir;
    delete result.outDir;
    delete result.declarationDir;
  }
  return result;
}

export const configPreference = (path: string) => {
  const base = posix.basename(path);
  return base === "tsconfig.json" ? 0 : base === "jsconfig.json" ? 1 : 2;
};
const isConfig = (path: string) => {
  const base = posix.basename(path);
  return /^(tsconfig|jsconfig).*\.json$/.test(base);
};
const isRelativeReference = (value: string) =>
  relativeSpecifier(value) || value.startsWith("/");

/** Virtual paths must not turn a host path outside the checkout into a
 * captured input or output by normalizing it against the virtual `/`. */
function scopedConfigPath(config: string, from: string, value: unknown) {
  if (
    typeof value !== "string" ||
    posix.isAbsolute(value) ||
    value.includes("\\") ||
    /^[A-Za-z]:/.test(value)
  )
    return false;
  const token = "${configDir}";
  const path =
    value === token || value.startsWith(token + "/")
      ? posix.join(posix.dirname(config), "." + value.slice(token.length))
      : posix.join(posix.dirname(from), value);
  return path !== ".." && !path.startsWith("../");
}

function scopedEmitOptions(
  config: string,
  from: string,
  object: Record<string, unknown>,
) {
  const options = object.compilerOptions as Record<string, unknown> | undefined;
  const inputs = [object.files, object.include].flatMap((field) =>
    Array.isArray(field) ? (field as unknown[]) : [],
  );
  const values = [
    options?.outDir,
    options?.outFile,
    options?.rootDir,
    options?.declarationDir,
    ...inputs,
  ];
  return values.every(
    (value) => value === undefined || scopedConfigPath(config, from, value),
  );
}

/**
 * Reads every captured TypeScript and JavaScript config into a project group:
 * its options, limitations, notes or failure, and the files it claims.
 */
export function readConfigs(
  files: readonly GraphFile[],
  contexts: readonly ContextFile[],
  fs: VirtualFileSystem,
  access: SnapshotAccess,
) {
  const { parseHost, configRead } = access;
  const groups: ProjectGroup[] = [];
  // Reference redirects reuse the parsed snapshot config across programs.
  const parsedConfigs = new Map<string, ts.ParsedCommandLine>();
  const emitConfigs = new Map<string, ts.ParsedCommandLine>();
  /** Configs whose settings are incomplete or unknown: a base that was not
   * read, or a config that failed (C-46 review 4). */
  const incompleteConfigs = new Set<string>();
  const claimed = new Map<string, ProjectGroup[]>();
  const claim = (path: string, group: ProjectGroup) => {
    const list = claimed.get(path) ?? [];
    if (!list.includes(group)) list.push(group);
    claimed.set(path, list);
  };
  const unreadable: ProjectGroup[] = [];
  // Configs another config extends, and configs a project reference names:
  // together they decide which configs are only shared bases (below).
  const extended = new Set<string>();
  const referenced = new Set<string>();
  const configs = contexts
    .filter((file) => isConfig(file.path))
    .sort((a, b) => compare(a.path, b.path));
  // Only captured context files can supply a base. The virtual file system
  // also includes ordinary source files. Index once on the first local lookup.
  let byPath: Map<string, ContextFile> | undefined;
  function contextAt(path: string | undefined) {
    if (path === undefined) return undefined;
    if (!byPath) {
      byPath = new Map();
      for (const file of contexts) {
        const key = file.path;
        if (!byPath.has(key)) byPath.set(key, file);
      }
    }
    return byPath.get(path);
  }
  const syntaxError = (source: ts.TsConfigSourceFile) => {
    const diagnostics = (
      source as ts.TsConfigSourceFile & {
        parseDiagnostics?: readonly ts.Diagnostic[];
      }
    ).parseDiagnostics;
    return diagnostics?.length
      ? ts.flattenDiagnosticMessageText(diagnostics[0]!.messageText, " ")
      : undefined;
  };
  /**
   * A config's parse and its value, or why it is unreadable: a syntax
   * error, or the compiler running out of stack reading it (deeply nested
   * JSON), which is reported as one.
   */
  const readJson = (
    path: string,
    text: string,
  ): { source?: ts.TsConfigSourceFile; unreadable?: string; raw?: unknown } => {
    try {
      const source = ts.parseJsonText(path, text);
      const unreadable = syntaxError(source);
      return unreadable
        ? { source, unreadable }
        : { source, raw: ts.convertToObject(source, []) as unknown };
    } catch (error) {
      if (!isStackLimit(error)) throw error;
      return { unreadable: "nested too deeply to read" };
    }
  };
  for (const config of configs) {
    const group: ProjectGroup = {
      config: config.path,
      directory: posix.dirname(config.path),
      options: forced(INFERRED),
      roots: [],
      limitations: [],
      absentBases: [],
      notes: [],
    };
    groups.push(group);
    const fail = (message: string) => {
      group.failure ??= message;
    };
    const read = readJson(toVirtual(config.path), config.text);
    const source = read.source;
    const syntax = read.unreadable;
    const raw = read.raw;
    if (syntax) fail(`Unreadable TypeScript config ${config.path}: ${syntax}`);
    else if (raw === null || typeof raw !== "object" || Array.isArray(raw))
      fail(`Unreadable TypeScript config ${config.path}: not an object`);
    const object = (
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
    ) as Record<string, unknown>;
    let emitPathsScoped = scopedEmitOptions(config.path, config.path, object);
    // `files`, `include` and `exclude` must be arrays of strings.
    const badSelection = (["files", "include", "exclude"] as const).find(
      (key) =>
        key in object &&
        !(
          Array.isArray(object[key]) &&
          (object[key] as unknown[]).every((item) => typeof item === "string")
        ),
    );
    if (badSelection)
      fail(
        `TypeScript config ${config.path} has an invalid "${badSelection}" (expected an array of strings)`,
      );
    /** Malformed JSON, a non-object root or an invalid selection: its own file selection cannot be read. */
    const selectionUnreadable =
      !!syntax || object !== raw || badSelection !== undefined;
    group.explicitSelection = "files" in object || "include" in object;
    // Follow the extends chain ourselves first so missing bases are classified, not ignored.
    const pending: [string, unknown][] = [[config.path, object.extends]];
    const seen = new Set<string>();
    const outsideBases = new Set<string>();
    while (pending.length && !group.failure) {
      const [from, value] = pending.pop()!;
      for (const base of (Array.isArray(value)
        ? value
        : value === undefined
          ? []
          : [value]) as unknown[]) {
        if (typeof base !== "string") {
          fail(`TypeScript config ${from} has an invalid extends value`);
          break;
        }
        const outside = (detail: string) =>
          group.limitations.push(
            `${from} extends "${base}" ${detail}; node_modules is never captured, so those settings are missing`,
          );
        const specifier = base.replaceAll("\\", "/");
        if (!isRelativeReference(specifier)) {
          emitPathsScoped = false;
          outside("from an external package");
          continue;
        }
        let target = posix.resolve(posix.dirname(toVirtual(from)), specifier);
        if (!scopedConfigPath(config.path, from, specifier)) {
          // TypeScript normalizes against the virtual root before reading.
          // An unrelated checkout file there must not supply even the file list.
          outsideBases.add(target);
          if (!target.endsWith(".json")) outsideBases.add(target + ".json");
          group.limitations.push(
            `${from} extends "${base}" outside the project. Index the directory containing both configs.`,
          );
          continue;
        }
        if (hasNodeModulesSegment(target)) {
          outside("inside node_modules");
          continue;
        }
        if (
          !virtualFileExists(fs, target) &&
          virtualFileExists(fs, target + ".json")
        )
          target += ".json";
        const path = fromVirtual(target);
        const context = contextAt(path);
        if (!context && path !== undefined && !isContextPath(path)) {
          // A followed base can be missing or excluded by the project walk.
          group.limitations.push(
            `${from} extends "${base}", which was not captured. Check the path and project exclusions.`,
          );
          continue;
        }
        if (!context) {
          group.absentBases.push(
            `TypeScript config ${from} extends "${base}", which is not there. If a step of the project generates it, run that step for more links.`,
          );
          continue;
        }
        if (seen.has(context.path)) continue;
        seen.add(context.path);
        extended.add(context.path);
        const baseRead = readJson(toVirtual(context.path), context.text);
        const baseSyntax = baseRead.unreadable;
        if (baseSyntax) {
          fail(
            `TypeScript config ${from} extends ${context.path}, which is unreadable: ${baseSyntax}`,
          );
          break;
        }
        const parsed = baseRead.raw;
        if (
          parsed === null ||
          typeof parsed !== "object" ||
          Array.isArray(parsed)
        ) {
          fail(
            `TypeScript config ${from} extends ${context.path}, which is unreadable: not an object`,
          );
          break;
        }
        const baseConfig = parsed as Record<string, unknown>;
        emitPathsScoped &&= scopedEmitOptions(
          config.path,
          context.path,
          baseConfig,
        );
        pending.push([context.path, baseConfig.extends]);
      }
    }
    // Missing references are recorded without adding roots outside the snapshot.
    for (const reference of Array.isArray(object.references)
      ? object.references
      : []) {
      const value =
        reference && typeof reference === "object"
          ? (reference as { path?: unknown }).path
          : undefined;
      if (typeof value !== "string") {
        group.notes.push(`${config.path}: invalid project reference (ignored)`);
        continue;
      }
      emitPathsScoped &&= scopedConfigPath(config.path, config.path, value);
      const target = posix.normalize(
        posix.join(posix.dirname(toVirtual(config.path)), value),
      );
      const named = fromVirtual(
        virtualFileExists(fs, target)
          ? target
          : posix.join(target, "tsconfig.json"),
      );
      if (named !== undefined) referenced.add(named);
      if (
        !virtualFileExists(fs, target) &&
        !virtualFileExists(fs, posix.join(target, "tsconfig.json"))
      )
        group.notes.push(
          `${config.path}: references "${value}", which is missing from the snapshot`,
        );
    }
    if (!syntax && source) {
      configRead.installed = false;
      const jsconfig = posix.basename(config.path).startsWith("jsconfig");
      const parsed = ts.parseJsonSourceFileConfigFileContent(
        source,
        outsideBases.size
          ? {
              ...parseHost,
              readFile: (path) =>
                outsideBases.has(path) ? undefined : parseHost.readFile(path),
            }
          : parseHost,
        posix.dirname(toVirtual(config.path)),
        jsconfig
          ? {
              allowJs: true,
              allowSyntheticDefaultImports: true,
              skipLibCheck: true,
            }
          : {},
        toVirtual(config.path),
      );
      if (!group.failure) {
        // A base reached by package name was read. Its settings are complete
        // unless it was unreadable (6053/5083), its root is not an object
        // (5092, C-60: `[]` or `55`), or its JSON has syntax errors (1xxx
        // diagnostics in another file): then the compiler drops what it
        // cannot read, and the marker stays.
        if (
          configRead.installed &&
          !parsed.errors.some(
            ({ code, file }) =>
              code === 6053 ||
              code === 5083 ||
              code === 5092 ||
              (code >= 1000 &&
                code < 2000 &&
                file !== undefined &&
                file.fileName !== toVirtual(config.path)),
          )
        )
          group.limitations = group.limitations.filter(
            (note) =>
              !note.endsWith(
                "node_modules is never captured, so those settings are missing",
              ),
          );
        const known = !group.limitations.length && !group.absentBases.length;
        if (known) {
          parsedConfigs.set(toVirtual(config.path), parsed);
          if (emitPathsScoped) emitConfigs.set(toVirtual(config.path), parsed);
        } else incompleteConfigs.add(toVirtual(config.path));
        group.notes.push(
          ...parsed.errors
            // 18003: "No inputs were found" is a normal state for solution-style configs.
            // 6053/5083: unreadable extends, already a limitation above.
            .filter(
              (error) =>
                error.code !== 18003 &&
                error.code !== 6053 &&
                error.code !== 5083,
            )
            .map(
              (error) =>
                `${config.path}: ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`,
            ),
        );
        if (group.absentBases.length) fillUnsaid(parsed.options);
        group.options = forced(parsed.options, emitPathsScoped && known);
        group.explicitTypes = parsed.options.types !== undefined;
        if (known)
          for (const output of [
            parsed.options.outDir,
            parsed.options.declarationDir,
          ])
            if (output && output !== posix.dirname(toVirtual(config.path)))
              fs.outputs.add(output);
        if (parsed.projectReferences?.length)
          group.references = parsed.projectReferences.filter((reference) =>
            virtualFileExists(fs, ts.resolveProjectReferencePath(reference)),
          );
      }
      // A broken config still claims whatever its own file list names. A config
      // whose selection cannot be read claims nothing here: the compiler would
      // hand back its default input list (every file), so only the guarded
      // directory fallback below applies.
      if (!selectionUnreadable)
        for (const name of parsed.fileNames) {
          const path = fromVirtual(name);
          if (path !== undefined) claim(path, group);
        }
    }
    // A config that failed (a missing relative base, a JSON syntax error in
    // it or a base) has unknown settings too (C-46 review 4).
    if (group.failure) incompleteConfigs.add(toVirtual(config.path));
    // Its own file selection cannot be read: it could own anything below its
    // directory (decided after every config, see below).
    if (group.failure && selectionUnreadable) unreadable.push(group);
  }
  // Never fall back onto files that a healthy config in the same directory
  // explicitly selects with its own `files`/`include`.
  for (const group of unreadable) {
    const directory = posix.dirname(group.config!);
    for (const file of files)
      if (
        underDirectory(file.path, directory) &&
        !(claimed.get(file.path) ?? []).some(
          (other) =>
            !other.failure &&
            other.explicitSelection &&
            posix.dirname(other.config!) === directory,
        )
      )
        claim(file.path, group);
  }
  return {
    groups,
    parsedConfigs,
    emitConfigs,
    incompleteConfigs,
    claimed,
    extended,
    referenced,
  };
}
