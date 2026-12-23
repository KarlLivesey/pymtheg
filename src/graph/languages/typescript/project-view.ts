// SPDX-License-Identifier: MIT
// One project's view of a program it shares with others (shared-projects.ts).
// Several steps read more of a program than the file they extract: its list
// of files, its resolved modules, why it includes a file (scoped-readers.ts
// PROGRAM_READERS). Through a view each reads what the project's own program
// would hold, in the same order, and what they keep per program is kept per
// project. The checker stays the shared one.
import ts from "typescript";
import type { ProjectGroup } from "./project.js";

/** Why the compiler includes a file (its FileIncludeKind; not public). */
const ROOT = 0;
const IMPORT = 3;
/** The kinds that name another file, in the order it follows them. */
const FOLLOWED = [4, 5, 7, IMPORT];
/** A type package of the config's `types`, or else each one installed. */
const AUTOMATIC_TYPES = 8;
const LIBRARY = 6;
/** Those that carry the installed package they led to. */
const IDENTIFYING = [IMPORT, 5, AUTOMATIC_TYPES];

interface Reason {
  kind: number;
  file?: string;
  index?: number;
  /** The name an automatic type package was asked for by. */
  typeReference?: string;
}
type ForEachResolution = (
  callback: (
    resolution: unknown,
    name: string,
    mode: ts.ResolutionMode,
    from: string,
  ) => void,
  file?: ts.SourceFile,
) => void;
export type CompilerProgram = ts.Program & {
  getFileIncludeReasons(): ReadonlyMap<string, readonly Reason[] | undefined>;
  getSourceFileByPath(path: string): ts.SourceFile | undefined;
  getAutomaticTypeDirectiveNames(): readonly string[];
  forEachResolvedModule: ForEachResolution;
  forEachResolvedTypeReferenceDirective: ForEachResolution;
};
export const pathOf = (file: ts.SourceFile): string =>
  (file as ts.SourceFile & { path: string }).path;
/** The file a module name resolved to in a program. */
export const resolvedName = (
  program: ts.Program,
  name: ts.StringLiteralLike,
): string | undefined =>
  (
    program as ts.Program & {
      getResolvedModuleFromModuleSpecifier(
        name: ts.StringLiteralLike,
      ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
    }
  ).getResolvedModuleFromModuleSpecifier(name)?.resolvedModule
    ?.resolvedFileName;

interface Reference {
  readonly to: string;
  /** Whether the compiler knows the target's installed package from it. */
  readonly identifies: boolean;
}
interface References {
  /** The files each file names, in the order the compiler follows them. */
  readonly named: ReadonlyMap<string, readonly Reference[]>;
  /** The files every program loads after its roots: the type packages in
   * the order they are asked for, then the default libraries. */
  readonly everywhere: readonly Reference[];
}
const references = new WeakMap<ts.Program, References>();

function referencesOf(program: CompilerProgram): References {
  const known = references.get(program);
  if (known) return known;
  const edges = new Map<
    string,
    (Reference & { at: number; index: number })[]
  >();
  // Not the order they were found in: a file can name one of them earlier.
  const asked = program.getAutomaticTypeDirectiveNames();
  const everywhere: { at: number; reference: Reference }[] = [];
  for (const [to, reasons] of program.getFileIncludeReasons())
    for (const { kind, file, index, typeReference } of reasons ?? []) {
      const identifies = IDENTIFYING.includes(kind);
      const reference = { to, identifies };
      if (kind === AUTOMATIC_TYPES)
        everywhere.push({ at: asked.indexOf(typeReference!), reference });
      // `lib` in the config's order; the compiler sorts them all itself.
      if (kind === LIBRARY)
        everywhere.push({ at: asked.length + (index ?? 0), reference });
      const at = FOLLOWED.indexOf(kind);
      if (at < 0 || file === undefined) continue;
      const list = edges.get(file) ?? [];
      list.push({ at, index: index!, to, identifies });
      edges.set(file, list);
    }
  for (const list of edges.values())
    list.sort((a, b) => a.at - b.at || a.index - b.index);
  const found = {
    named: edges,
    everywhere: everywhere
      .sort((a, b) => a.at - b.at)
      .map(({ reference }) => reference),
  };
  references.set(program, found);
  return found;
}

/** What a program of some roots alone would hold. */
export interface Loaded {
  /** Its files in its order: each after the files it names, the default
   * libraries first. */
  readonly files: readonly ts.SourceFile[];
  /** The file each installed package file is read from, by its identity: the
   * first copy the compiler comes to. It reads a later copy from that one,
   * and does not follow what the later copy names. */
  readonly copies: ReadonlyMap<string, string>;
}

/**
 * What a program of these roots alone would hold, read off one that holds
 * more. `identities` gives the installed package files of a program that was
 * built without redirecting copies.
 */
export function loadedFrom(
  program: ts.Program,
  roots: readonly string[],
  identities: ReadonlyMap<string, string> = new Map(),
): Loaded {
  const compiler = program as CompilerProgram;
  const { named, everywhere } = referencesOf(compiler);
  const seen = new Set<string>();
  const found: ts.SourceFile[] = [];
  const copies = new Map<string, string>();
  /** Takes up a file; the files it names, unless it is a later copy. */
  const open = ({ to, identifies }: Reference) => {
    seen.add(to);
    const file = compiler.getSourceFileByPath(to);
    const identity =
      identifies && file ? identities.get(file.fileName) : undefined;
    if (identity !== undefined) {
      const first = copies.get(identity);
      if (first !== undefined) return { file, names: [], next: 0 };
      copies.set(identity, file!.fileName);
    }
    return { file, names: named.get(to) ?? [], next: 0 };
  };
  // Without recursion: a chain of imports can be longer than the stack.
  const follow = (start: Reference) => {
    if (seen.has(start.to)) return;
    const path = [open(start)];
    for (let top = path.at(-1); top; top = path.at(-1)) {
      const next = top.names[top.next++];
      if (!next) {
        if (top.file) found.push(top.file);
        path.pop();
      } else if (!seen.has(next.to)) path.push(open(next));
    }
  };
  for (const root of roots) {
    const file = program.getSourceFile(root);
    if (file) follow({ to: pathOf(file), identifies: false });
  }
  for (const each of everywhere) follow(each);
  const isLibrary = (file: ts.SourceFile) =>
    program.isSourceFileDefaultLibrary(file);
  const libraries = new Set(found.filter(isLibrary));
  return {
    files: [
      ...program.getSourceFiles().filter((file) => libraries.has(file)),
      ...found.filter((file) => !libraries.has(file)),
    ],
    copies,
  };
}

const views = new WeakMap<ts.Program, Map<ProjectGroup, ts.Program>>();

/** `project`'s view of `program`, one per program and project. */
export function projectView(
  program: ts.Program,
  project: ProjectGroup,
): ts.Program {
  let known = views.get(program);
  if (!known) views.set(program, (known = new Map<ProjectGroup, ts.Program>()));
  let view = known.get(project);
  if (!view) known.set(project, (view = viewOf(program, project)));
  return view;
}

function viewOf(shared: ts.Program, project: ProjectGroup): ts.Program {
  const program = shared as CompilerProgram;
  const { files } = loadedFrom(program, project.roots);
  const paths = new Set(files.map(pathOf));
  const roots = new Set(
    project.roots.flatMap((root) => {
      const file = program.getSourceFile(root);
      return file ? [pathOf(file)] : [];
    }),
  );
  const own = (file: ts.SourceFile | undefined) =>
    file && paths.has(pathOf(file)) ? file : undefined;
  const fromOwn =
    (each: ForEachResolution): ForEachResolution =>
    (callback, file) =>
      each((resolution, name, mode, from) => {
        if (paths.has(from)) callback(resolution, name, mode, from);
      }, file);
  let reasons: Map<string, Reason[]> | undefined;
  const view: Partial<CompilerProgram> = {
    getSourceFiles: () => files,
    getSourceFile: (name) => own(program.getSourceFile(name)),
    getSourceFileByPath: (path) => own(program.getSourceFileByPath(path)),
    getRootFileNames: () => project.roots,
    getCompilerOptions: () => project.options,
    forEachResolvedModule: fromOwn(program.forEachResolvedModule),
    forEachResolvedTypeReferenceDirective: fromOwn(
      program.forEachResolvedTypeReferenceDirective,
    ),
    getFileIncludeReasons: () =>
      (reasons ??= new Map(
        [...program.getFileIncludeReasons()].flatMap(([path, list]) =>
          paths.has(path)
            ? [
                [
                  path,
                  (list ?? []).filter(({ kind, file }) =>
                    kind === ROOT
                      ? roots.has(path)
                      : file === undefined || paths.has(file),
                  ),
                ] as const,
              ]
            : [],
        ),
      )),
  };
  return Object.assign(Object.create(program) as ts.Program, view);
}
