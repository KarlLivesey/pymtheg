// SPDX-License-Identifier: MIT
// Which projects can be one program. A repository of many small projects
// built one program for each, and parsed, bound and resolved the files they
// have in common again every time: nestjs/nest's 225 programs loaded 2,449
// files 104,354 times. Projects are one program when nothing in it can give
// a file of one another meaning than its own program would:
// - their options are the same, but for those that only say what is written
//   out or which errors are reported;
// - they load the same default libraries;
// - what a file of one adds for files that never import it (a script's
//   declarations, `declare global`, a module it declares or extends) is
//   named by no file of a project that does not load it.
// Each project then reads the program through its own view (project-view.ts).
import { posix } from "node:path";
import ts from "typescript";
import { globalNames } from "./assumption-reach.js";
import type { ProjectGroup, ProjectModel } from "./project.js";
import {
  answersWithout,
  sharedAnswers,
  type SharedAnswers,
} from "./project-host.js";
import { optionsKey } from "./project-parses.js";
import { fromVirtual, LIB_ROOT } from "./project-paths.js";
import { filesFrom, pathOf } from "./project-view.js";

/**
 * Options that decide neither a type nor where an import leads: output
 * files, and errors no link is read from. Any option not named here keeps
 * projects apart when it differs.
 */
const NO_MEANING = new Set([
  ...["allowUnreachableCode", "allowUnusedLabels", "composite"],
  ...["configFile", "configFilePath", "declaration", "declarationDir"],
  ...["declarationMap", "emitBOM", "emitDeclarationOnly", "importHelpers"],
  ...["incremental", "inlineSourceMap", "inlineSources", "mapRoot"],
  ...["newLine", "noEmit", "noEmitHelpers", "noEmitOnError"],
  ...["noFallthroughCasesInSwitch", "noImplicitOverride"],
  ...["noImplicitReturns", "noPropertyAccessFromIndexSignature"],
  ...["noUnusedLocals", "noUnusedParameters", "outDir", "outFile"],
  ...["pathsBasePath", "plugins", "pretty", "removeComments", "rootDir"],
  ...["skipDefaultLibCheck", "skipLibCheck", "sourceMap", "sourceRoot"],
  ...["strict", "strictPropertyInitialization", "stripInternal"],
  ...["tsBuildInfoFile"],
]);
/** Options `strict` sets where they are not set themselves. */
const STRICT = [
  ...["alwaysStrict", "noImplicitAny", "noImplicitThis"],
  ...["strictBindCallApply", "strictBuiltinIteratorReturn"],
  ...["strictFunctionTypes", "strictNullChecks"],
  "useUnknownInCatchVariables",
];
/** Options by which a package finds the source of its own output. */
const OWN_OUTPUT = [
  ...["composite", "configFilePath", "declarationDir", "outDir", "rootDir"],
];
/** The most source text, in characters, of projects put in one program. */
export const SHARED_SOURCE = 4 * 1024 * 1024;
/** The most projects put in one program: each is compared with the others. */
const SHARED_PROJECTS = 512;

/** What of a project's config can give its files another meaning. */
function settingsOf(
  model: ProjectModel,
  { options, directory }: ProjectGroup,
  ownOutput: boolean,
): string {
  const values: Record<string, unknown> = { ...options };
  for (const name of STRICT) values[name] ??= options.strict === true;
  const kept = Object.entries(values).filter(
    ([name, value]) =>
      value !== undefined &&
      value !== false &&
      (!NO_MEANING.has(name) || (ownOutput && OWN_OUTPUT.includes(name))),
  );
  // Relative `paths` start at the config that wrote them.
  if (options.paths)
    kept.push(["pathsBasePath", options.baseUrl ?? options.pathsBasePath]);
  // Type packages are looked for in every folder above the config's.
  if (!options.types || options.types.length)
    kept.push(["types from", model.packageFolders(directory)]);
  return JSON.stringify(kept.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * The groups in runs to analyse together: those with the same settings, up
 * to `source` characters of their own text; every other group alone. By
 * index.
 */
export function projectRuns(
  model: ProjectModel,
  source: number = SHARED_SOURCE,
): number[][] {
  const runs: number[][] = [];
  const open = new Map<string, { run: number[]; size: number }>();
  model.groups.forEach((group, index) => {
    if (
      !group.roots.length ||
      group.failure !== undefined ||
      group.references?.length ||
      group.limitations.length
    ) {
      runs.push([index]);
      return;
    }
    const key = settingsOf(model, group, false);
    const size = model.sourceSize(group);
    const last = open.get(key);
    if (
      last &&
      last.size + size <= source &&
      last.run.length < SHARED_PROJECTS
    ) {
      last.run.push(index);
      last.size += size;
    } else {
      const run = [index];
      runs.push(run);
      open.set(key, { run, size });
    }
  });
  // Those that parse files alike follow one another: a program starts from
  // the parses of the one before (project-parses.ts).
  const alike = new Map<string, number[][]>();
  for (const run of runs) {
    const key = optionsKey(model.groups[run[0]!]!);
    alike.set(key, [...(alike.get(key) ?? []), run]);
  }
  return [...alike.values()].flat();
}

/** What the compiler's parser and binder record on a file. */
type Source = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
  ambientModuleNames?: readonly string[];
  identifiers: ReadonlyMap<string, string>;
  packageJsonScope?: {
    contents?: { packageJsonContent?: { name?: unknown; exports?: unknown } };
  };
};
const internals = ts as unknown as {
  bindSourceFile?: (file: ts.SourceFile, options: ts.CompilerOptions) => void;
  getLibraryNameFromLibFileName?: (name: string) => string;
};
if (!internals.bindSourceFile || !internals.getLibraryNameFromLibFileName)
  throw Error("The pinned TypeScript compiler no longer exposes its binder");

/** Whether a module name matches one declared, with at most one `*`. */
function matches(declared: string, name: string): boolean {
  const star = declared.indexOf("*");
  if (star < 0) return declared === name;
  const [before, after] = [declared.slice(0, star), declared.slice(star + 1)];
  return (
    name.length >= before.length + after.length &&
    name.startsWith(before) &&
    name.endsWith(after)
  );
}

/** The files of `program` that can see what `file` adds without importing
 * it; undefined when it adds nothing. */
function seenBy(
  program: ts.Program,
  file: Source,
): ReadonlySet<ts.SourceFile> | undefined {
  internals.bindSourceFile!(file, program.getCompilerOptions());
  const names = new Set<string>();
  const modules: string[] = [];
  for (const name of globalNames(file))
    if (name.startsWith('"')) modules.push(name.slice(1, -1));
    else names.add(name);
  const extended: ts.StringLiteral[] = [];
  for (const name of file.moduleAugmentations ?? []) {
    if (!ts.isStringLiteral(name)) continue;
    extended.push(name);
    // A name it extends may be declared in a file the module re-exports.
    const added = (name.parent as unknown as { symbol?: ts.Symbol }).symbol;
    for (const each of added?.exports?.keys() ?? [])
      names.add(ts.unescapeLeadingUnderscores(each));
  }
  if (!names.size && !modules.length && !extended.length) return undefined;
  const targets = new Set(
    extended.map(
      (name) => resolvedName(program, name) ?? `unresolved ${name.text}`,
    ),
  );
  const importsOne = (other: Source) =>
    other.imports?.some(
      ({ text }) =>
        modules.some((declared) => matches(declared, text)) ||
        targets.has(`unresolved ${text}`),
    );
  const seen = new Set<ts.SourceFile>();
  for (const other of program.getSourceFiles() as readonly Source[])
    if (
      other !== file &&
      (targets.has(other.fileName) ||
        [...names].some((name) => other.identifiers.has(name)) ||
        importsOne(other) ||
        other.ambientModuleNames?.some((name) => modules.includes(name)))
    )
      seen.add(other);
  return seen;
}

const resolvedName = (program: ts.Program, name: ts.StringLiteralLike) =>
  (
    program as ts.Program & {
      getResolvedModuleFromModuleSpecifier(
        name: ts.StringLiteralLike,
      ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
    }
  ).getResolvedModuleFromModuleSpecifier(name)?.resolvedModule
    ?.resolvedFileName;

/** Whether a checkout file imports its own package by name, or by `#name`:
 * the compiler leads that from the package's output to its source. */
function importsItself(file: Source): boolean {
  if (file.fileName.includes("/node_modules/")) return false;
  const own = file.packageJsonScope?.contents?.packageJsonContent;
  const name = own?.exports !== undefined && own.name;
  return !!file.imports?.some(
    ({ text }) =>
      text.startsWith("#") ||
      (typeof name === "string" &&
        (text === name || text.startsWith(`${name}/`))),
  );
}

/** Projects that are one program, and what is known of it already. */
export interface SharedProjects {
  readonly members: readonly ProjectGroup[];
  readonly answers: SharedAnswers;
}

/**
 * Splits projects of the same settings into those that can be one program;
 * each is alone where that cannot be told: the compiler throws, or their
 * installed declarations exceed one program's budget.
 */
export function sharedProjects(
  model: ProjectModel,
  groups: readonly ProjectGroup[],
): SharedProjects[] {
  try {
    const found = splitProjects(model, groups, false, sharedAnswers());
    if (found) return found;
  } catch {
    // What the compiler throws on is found again, and reported, in the
    // project's own program. A file it was binding is not used again.
    model.forgetParses();
  }
  return groups.map((group) => ({
    members: [group],
    answers: sharedAnswers(),
  }));
}

/**
 * All of the projects are built as one program, without a checker, and each
 * project's own files are read off it. What it parsed and resolved is kept
 * for the programs that follow. Undefined if none of them can share.
 */
function splitProjects(
  model: ProjectModel,
  groups: readonly ProjectGroup[],
  ownOutput: boolean,
  answers: SharedAnswers,
): SharedProjects[] | undefined {
  const all = model.sharedGroup(groups, answers);
  const host = model.host(all);
  const program = ts.createProgram({
    rootNames: all.roots.filter(
      (root) => !model.parseFailures.has(root.slice(1)),
    ),
    options: all.options,
    host,
  });
  // A library replaced for one project would be the others' too.
  if (
    model.dependencyLimit(all) ||
    groups.some((group) => replacesLibrary(program, host, group))
  )
    return undefined;
  model.keepParses(answers);
  const files = program.getSourceFiles() as readonly Source[];
  const isLibrary = (file: ts.SourceFile) =>
    program.isSourceFileDefaultLibrary(file);
  const seen = new Map<ts.SourceFile, ReadonlySet<ts.SourceFile>>();
  for (const file of files) {
    if (isLibrary(file)) continue;
    const by = seenBy(program, file);
    if (by) seen.set(file, by);
  }
  const alone: ProjectGroup[] = [];
  const apart: ProjectGroup[] = [];
  const shared: {
    members: ProjectGroup[];
    libraries: string;
    files: Set<ts.SourceFile>;
    adding: Set<ts.SourceFile>;
  }[] = [];
  /** Whether `one` can do without the files that only `other` loads. */
  const unseen = (
    adding: Iterable<ts.SourceFile>,
    one: ReadonlySet<ts.SourceFile>,
  ) => {
    for (const file of adding)
      if (!one.has(file))
        for (const by of seen.get(file)!) if (one.has(by)) return false;
    return true;
  };
  for (const group of groups) {
    const own = new Set(filesFrom(program, group.roots));
    if (asksForFailed(model, program, group, own)) {
      alone.push(group);
      continue;
    }
    if (!ownOutput && ([...own] as Source[]).some(importsItself)) {
      apart.push(group);
      continue;
    }
    const libraries = [...own]
      .filter(isLibrary)
      .map((file) => file.fileName)
      .join();
    const adding = new Set([...own].filter((file) => seen.has(file)));
    const fit = shared.find(
      (each) =>
        each.libraries === libraries &&
        unseen(adding, each.files) &&
        unseen(each.adding, own),
    );
    if (!fit) {
      shared.push({ members: [group], libraries, files: own, adding });
      continue;
    }
    fit.members.push(group);
    for (const file of own) fit.files.add(file);
    for (const file of adding) fit.adding.add(file);
  }
  const found: SharedProjects[] = shared.map(({ members }) => ({
    members,
    answers,
  }));
  const bySettings = new Map<string, ProjectGroup[]>();
  for (const group of apart) {
    const key = settingsOf(model, group, true);
    bySettings.set(key, [...(bySettings.get(key) ?? []), group]);
  }
  const ownImporters = files.filter(importsItself).map(pathOf);
  for (const group of alone)
    found.push({
      members: [group],
      answers: answersWithout(answers, ownImporters),
    });
  for (const members of bySettings.values()) {
    const start = answersWithout(answers, ownImporters);
    const split =
      members.length > 1 && splitProjects(model, members, true, start);
    if (split) found.push(...split);
    else
      for (const group of members)
        found.push({ members: [group], answers: start });
  }
  return found;
}

/** Whether a package replaces one of the program's libraries for a project
 * (`@typescript/lib-*`, looked for from the config's folder up). */
function replacesLibrary(
  program: ts.Program,
  host: ts.CompilerHost,
  group: ProjectGroup,
): boolean {
  const { resolvedLibReferences } = program as ts.Program & {
    resolvedLibReferences?: ReadonlyMap<string, unknown>;
  };
  const { resolveLibrary } = host as {
    resolveLibrary?: (
      name: string,
      from: string,
      options: ts.CompilerOptions,
    ) => ts.ResolvedModuleWithFailedLookupLocations;
  };
  const from = posix.join("/", group.directory, "__lib_node_modules_lookup__");
  return [...(resolvedLibReferences?.keys() ?? [])].some(
    (file) =>
      resolveLibrary!(
        internals.getLibraryNameFromLibFileName!(file),
        from,
        group.options,
      ).resolvedModule !== undefined,
  );
}

/** Whether the project loads, or names as its own, a file that failed. */
function asksForFailed(
  model: ProjectModel,
  program: ts.Program,
  group: ProjectGroup,
  own: ReadonlySet<ts.SourceFile>,
): boolean {
  if (group.roots.some((root) => model.parseFailures.has(root.slice(1))))
    return true;
  const failed = (name: string | undefined) => {
    const path = name === undefined ? undefined : fromVirtual(name);
    return path !== undefined && model.parseFailures.has(path);
  };
  if (!model.parseFailures.size) return false;
  for (const file of own as ReadonlySet<Source>) {
    if (file.fileName.startsWith(`${LIB_ROOT}/`)) continue;
    if (
      file.imports?.some((name) => failed(resolvedName(program, name))) ||
      file.referencedFiles.some(({ fileName }) =>
        failed(posix.join(posix.dirname(file.fileName), fileName)),
      )
    )
      return true;
  }
  return false;
}
