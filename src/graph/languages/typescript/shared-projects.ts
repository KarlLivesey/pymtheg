// SPDX-License-Identifier: MIT
// Which projects can be one program. A repository of many small projects
// built one program for each, and parsed, bound and resolved the files they
// have in common again every time: nestjs/nest's 225 programs loaded 2,449
// files 104,354 times. Projects are one program when nothing in it can give
// a file of one another meaning than its own program would:
// - their options are the same, but for those that only say what is written
//   out or which errors are reported;
// - what their files name leads to the same places from each one's own
//   options and folder: asked once the program is built (folder-answers.ts);
// - they load the same default libraries;
// - what a file of one adds for files that never import it (a script's
//   declarations, `declare global`, a module it declares or extends) is
//   named by no file of a project that does not load it.
// Each project then reads the program through its own view (project-view.ts).
import { posix } from "node:path";
import ts from "typescript";
import { dropTouching } from "./added-types.js";
import type { ProjectGroup, ProjectModel } from "./project.js";
import {
  answersWithout,
  sharedAnswers,
  type SharedAnswers,
} from "./project-host.js";
import { optionsKey } from "./project-parses.js";
import { fromVirtual, LIB_ROOT } from "./project-paths.js";
import {
  loadedFrom,
  pathOf,
  resolvedName,
  type Loaded,
} from "./project-view.js";
import { additions } from "./shared-names.js";
import {
  foldersOf,
  OWN_OUTPUT,
  typePackages,
  verified,
  type KnownAnswers,
} from "./folder-answers.js";

/**
 * Options that decide neither a type nor where an import leads: output
 * files, and errors no link is read from. Any option not named here keeps
 * projects apart when it differs.
 */
const NO_MEANING = new Set([
  ...["composite", "configFile", "configFilePath"],
  ...["declaration", "declarationDir"],
  ...["declarationMap", "emitBOM", "emitDeclarationOnly"],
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
/** The most source text, in characters, of projects put in one program. */
export const SHARED_SOURCE = 4 * 1024 * 1024;
/** The most projects put in one program: each is compared with the others. */
const SHARED_PROJECTS = 512;

/** Tests only: puts projects together whatever `paths` and type packages they
 * have, so that what each gets rests on `verified` alone. */
export const sharingTesting = { withoutGuess: false };

/** What of a project's config can give its files another meaning. */
export function settingsOf(
  { options, directory }: Pick<ProjectGroup, "options" | "directory">,
  ownOutput: boolean,
): string {
  const values: Record<string, unknown> = { ...options };
  // Relative `paths` start at the config that wrote them: as whole paths, two
  // that are the same lead every name to the same places, there or not.
  const base = options.baseUrl ?? (options.pathsBasePath as string | undefined);
  if (sharingTesting.withoutGuess) delete values.paths;
  else if (options.paths && base !== undefined)
    values.paths = Object.entries(options.paths).map(([pattern, places]) => [
      pattern,
      Array.isArray(places)
        ? places.map((place) =>
            posix.isAbsolute(place)
              ? posix.normalize(place)
              : posix.join(base, place),
          )
        : [base, places],
    ]);
  for (const name of STRICT) values[name] ??= options.strict === true;
  const kept = Object.entries(values).filter(
    ([name, value]) =>
      value !== undefined &&
      (!NO_MEANING.has(name) || (ownOutput && OWN_OUTPUT.includes(name))),
  );
  if (options.types?.some((name) => ts.isExternalModuleNameRelative(name)))
    kept.push(["types beside", directory]);
  return JSON.stringify(kept.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * What a project's config says of it, undefined where that cannot be worked
 * out: a config can hold anything in place of a list or a name. Such a project
 * is put together with no other, so what then fails is only its own.
 */
function asked<T>(ask: () => T): T | undefined {
  try {
    return ask();
  } catch {
    return undefined;
  }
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
  // Of those with the same settings, the ones that would find other type
  // packages are not put together, unless all look in the same folders.
  const settings = model.groups.map((group) =>
    !group.roots.length ||
    group.failure !== undefined ||
    group.references?.length ||
    group.limitations.length ||
    group.absentBases.length
      ? undefined
      : asked(() => ({
          same: settingsOf(group, false),
          folders: foldersOf(model, group),
        })),
  );
  const folders = new Map<string, Set<string>>();
  for (const own of settings)
    if (own)
      folders.set(
        own.same,
        (folders.get(own.same) ?? new Set()).add(own.folders),
      );
  // Asked once for all that have the same settings and look in the same
  // folders: a checkout can have thousands of projects without a config.
  const packages = new Map<string, string | undefined>();
  const packagesOf = (group: ProjectGroup, own: string) => {
    if (!packages.has(own))
      packages.set(
        own,
        asked(() => typePackages(model, group)),
      );
    return packages.get(own);
  };
  model.groups.forEach((group, index) => {
    const own = settings[index];
    const same = own?.same;
    const found =
      own && folders.get(own.same)!.size > 1 && !sharingTesting.withoutGuess
        ? packagesOf(group, `${own.same}\n${own.folders}`)
        : "";
    const key =
      same === undefined || found === undefined ? undefined : same + found;
    if (key === undefined) {
      runs.push([index]);
      return;
    }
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
    const first = model.groups[run[0]!]!;
    const key = asked(() => optionsKey(first)) ?? "";
    alike.set(key, [...(alike.get(key) ?? []), run]);
  }
  return [...alike.values()].flat();
}

/** What the compiler's parser records on a file. */
type Source = ts.SourceFile & {
  imports?: readonly ts.StringLiteralLike[];
  /** Set on a second copy of an installed package's file. */
  redirectInfo?: unknown;
  packageJsonScope?: {
    contents?: { packageJsonContent?: { name?: unknown; exports?: unknown } };
  };
};
const { getLibraryNameFromLibFileName } = ts as unknown as {
  getLibraryNameFromLibFileName?: (name: string) => string;
};
if (!getLibraryNameFromLibFileName)
  throw Error("The pinned TypeScript compiler no longer names its libraries");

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
 * installed declarations exceed one program's budget. With an `earlier` text of
 * a file, of the same imports and declarations, it holds for both.
 */
export function sharedProjects(
  model: ProjectModel,
  groups: readonly ProjectGroup[],
  earlier?: ts.SourceFile,
): SharedProjects[] {
  try {
    const found = splitProjects(model, groups, false, sharedAnswers(), earlier);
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

/** Projects found to be one program so far. */
interface Together {
  readonly members: ProjectGroup[];
  readonly libraries: string;
  readonly files: Set<ts.SourceFile>;
  readonly adding: Set<ts.SourceFile>;
  /** What each member's own program holds. */
  readonly loaded: Loaded[];
}

/** The keys of each file that another file has too: only these merge. */
function mergingKeys(adds: ReturnType<typeof additions>) {
  const declared = new Map<string, number>();
  for (const { keys } of adds.values())
    for (const key of keys) declared.set(key, (declared.get(key) ?? 0) + 1);
  const found = new Map<ts.SourceFile, string[]>();
  for (const [file, { keys }] of adds) {
    const shared = [...keys].filter((key) => declared.get(key)! > 1);
    if (shared.length) found.set(file, shared);
  }
  return found;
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
  earlier: ts.SourceFile | undefined,
): SharedProjects[] | undefined {
  const all = model.sharedGroup(groups, answers);
  const host = model.host(all);
  const identities = withoutIdentities(host);
  const program = ts.createProgram({
    rootNames: all.roots.filter(
      (root) => !model.parseFailures.has(root.slice(1)),
    ),
    options: all.options,
    host,
  });
  // A library replaced for one project would be the others' too. It is found
  // in the folders where a project finds its packages: asked once for each.
  const byFolders = new Map(
    groups.map((group) => [foldersOf(model, group), group]),
  );
  if (
    model.dependencyLimit(all) ||
    [...byFolders.values()].some((group) =>
      replacesLibrary(program, host, group),
    )
  )
    return undefined;
  model.keepParses(answers);
  const files = program.getSourceFiles() as readonly Source[];
  // Read from another copy after all: nothing here tells whose it is.
  if (files.some((file) => file.redirectInfo)) return undefined;
  const own = new Map(
    groups.map((group) => [
      group,
      loadedFrom(program, group.roots, identities),
    ]),
  );
  const single = (group: ProjectGroup) => ({
    members: [group],
    answers: sharedAnswers(),
  });
  const alone = new Set<ProjectGroup>();
  // A file that turns the default libraries off does so for the program:
  // this one holds none, so the other projects are looked at again.
  const bare = new Set(
    files.filter(
      (file) =>
        file.hasNoDefaultLib && !file.fileName.startsWith(`${LIB_ROOT}/`),
    ),
  );
  if (bare.size) {
    const [without, others] = [
      groups.filter((group) =>
        own.get(group)!.files.some((file) => bare.has(file)),
      ),
      groups.filter(
        (group) => !own.get(group)!.files.some((file) => bare.has(file)),
      ),
    ];
    if (without.length) {
      const split =
        others.length > 1 &&
        splitProjects(model, others, ownOutput, sharedAnswers(), earlier);
      return [...without.map(single), ...(split || others.map(single))];
    }
  }
  const adds = additions(program, earlier);
  const merging = mergingKeys(adds);
  const apart: ProjectGroup[] = [];
  // Those that would get another answer to some question of their files.
  const differ: ProjectGroup[] = [];
  const dropped: ProjectGroup[] = [];
  const known: KnownAnswers = new Map();
  const failing = asksForFailed(model, program);
  const serves = (group: ProjectGroup) =>
    verified(program, host, model, group, own.get(group)!.files, known);
  const shared: Together[] = [];
  /** Whether a project can join others in one program. */
  const fits = (others: Together, one: Together): boolean => {
    if (others.libraries !== one.libraries) return false;
    /** Whether what only the other side loads goes unseen here. */
    const unseen = (
      adding: ReadonlySet<ts.SourceFile>,
      here: ReadonlySet<ts.SourceFile>,
    ) =>
      [...adding].every(
        (file) =>
          here.has(file) ||
          ![...adds.get(file)!.seenBy].some((by) => here.has(by)),
      );
    if (!unseen(one.adding, others.files) || !unseen(others.adding, one.files))
      return false;
    const all = loadedFrom(
      program,
      [...others.members, ...one.members].flatMap(({ roots }) => roots),
      identities,
    );
    const place = new Map(all.files.map((file, at) => [file, at]));
    return [...others.loaded, ...one.loaded].every(({ files, copies }) => {
      // Each package file is read from the copy the project's own program
      // reads it from.
      for (const [identity, path] of copies)
        if (all.copies.get(identity) !== path) return false;
      // Declarations of one thing merge in the order of their files: which
      // overload answers follows it. (Types are created by path instead,
      // declared-types.ts.)
      const last = new Map<string, number>();
      for (const file of files)
        for (const key of merging.get(file) ?? []) {
          const at = place.get(file)!;
          if (at < (last.get(key) ?? -1)) return false;
          last.set(key, at);
        }
      return true;
    });
  };
  for (const group of groups) {
    const loaded = own.get(group)!;
    const found = loaded.files;
    const files = new Set(found);
    // Its own program is then without a package this one has.
    if (dropTouching(group, program, found)) {
      dropped.push(group);
      continue;
    }
    if (
      group.roots.some((root) => model.parseFailures.has(root.slice(1))) ||
      found.some(failing)
    ) {
      alone.add(group);
      continue;
    }
    if (!serves(group)) {
      // Its output settings can be why: such projects are looked at again,
      // those of the same ones together.
      const byOutput = !ownOutput && (found as Source[]).some(importsItself);
      (byOutput ? apart : differ).push(group);
      continue;
    }
    const one: Together = {
      members: [group],
      libraries: found
        .filter((file) => program.isSourceFileDefaultLibrary(file))
        .map((file) => file.fileName)
        .join(),
      files,
      adding: new Set(found.filter((file) => adds.has(file))),
      loaded: [loaded],
    };
    const fit = shared.find((each) => fits(each, one));
    if (!fit) {
      shared.push(one);
      continue;
    }
    fit.members.push(group);
    fit.loaded.push(loaded);
    for (const file of one.files) fit.files.add(file);
    for (const file of one.adding) fit.adding.add(file);
  }
  const found: SharedProjects[] = shared.map(({ members }) => ({
    members,
    answers,
  }));
  found.push(...[...differ, ...dropped].map(single));
  const bySettings = new Map<string, ProjectGroup[]>();
  for (const group of apart) {
    const key = settingsOf(group, true);
    bySettings.set(key, [...(bySettings.get(key) ?? []), group]);
  }
  const ownImporters = files.filter(importsItself).map(pathOf);
  for (const group of alone)
    found.push({
      members: [group],
      answers: serves(group)
        ? answersWithout(answers, ownImporters)
        : sharedAnswers(),
    });
  for (const members of bySettings.values()) {
    const start = answersWithout(answers, ownImporters);
    const split =
      members.length > 1 && splitProjects(model, members, true, start, earlier);
    if (split) found.push(...split);
    else
      for (const group of members)
        found.push({
          members: [group],
          // What they resolved to was another project's question.
          answers: { ...sharedAnswers(), parses: answers.parses },
        });
  }
  return found;
}

/**
 * Makes a host leave out which installed package a file belongs to, and
 * gives that by file as it answers. The compiler reads a second copy of a
 * package's file from the first one, which here can be another project's.
 */
function withoutIdentities(host: ts.CompilerHost): ReadonlyMap<string, string> {
  const identities = new Map<string, string>();
  const without = <
    T extends ts.ResolvedModuleFull | ts.ResolvedTypeReferenceDirective,
  >(
    resolved: T | undefined,
  ): T | undefined => {
    const { packageId, resolvedFileName } = resolved ?? {};
    if (!packageId || resolvedFileName === undefined) return resolved;
    const { name, subModuleName, version, peerDependencies } =
      packageId as ts.PackageId & { peerDependencies?: string };
    identities.set(
      resolvedFileName,
      JSON.stringify([name, subModuleName, version, peerDependencies]),
    );
    return { ...resolved!, packageId: undefined };
  };
  const modules = host.resolveModuleNameLiterals!.bind(host);
  host.resolveModuleNameLiterals = (...asked) =>
    modules(...asked).map((answer) => ({
      ...answer,
      resolvedModule: without(answer.resolvedModule as ts.ResolvedModuleFull),
    }));
  const types = host.resolveTypeReferenceDirectiveReferences?.bind(host);
  if (types)
    host.resolveTypeReferenceDirectiveReferences = (...asked) =>
      types(...asked).map((answer) => ({
        ...answer,
        resolvedTypeReferenceDirective: without(
          answer.resolvedTypeReferenceDirective,
        ),
      }));
  return identities;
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
      resolveLibrary!(getLibraryNameFromLibFileName!(file), from, group.options)
        .resolvedModule !== undefined,
  );
}

/** Whether a file of the program names one that failed: the same for every
 * project that loads it, so worked out once. */
function asksForFailed(model: ProjectModel, program: ts.Program) {
  const failed = (name: string | undefined) => {
    const path = name === undefined ? undefined : fromVirtual(name);
    return path !== undefined && model.parseFailures.has(path);
  };
  const asks = (file: Source): boolean =>
    !file.fileName.startsWith(`${LIB_ROOT}/`) &&
    (!!file.imports?.some((name) => failed(resolvedName(program, name))) ||
      file.referencedFiles.some(({ fileName }) =>
        failed(posix.join(posix.dirname(file.fileName), fileName)),
      ));
  const known = new Map<ts.SourceFile, boolean>();
  return (file: ts.SourceFile): boolean => {
    if (!model.parseFailures.size) return false;
    let answer = known.get(file);
    if (answer === undefined) known.set(file, (answer = asks(file)));
    return answer;
  };
}
