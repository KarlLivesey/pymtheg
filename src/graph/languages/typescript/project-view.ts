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
/** A default library, or an automatic type package: in every program. */
const EVERYWHERE = [8, 6];

interface Reason {
  kind: number;
  file?: string;
  index?: number;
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
  forEachResolvedModule: ForEachResolution;
  forEachResolvedTypeReferenceDirective: ForEachResolution;
};
export const pathOf = (file: ts.SourceFile): string =>
  (file as ts.SourceFile & { path: string }).path;

interface References {
  /** The files each file names, in the order the compiler follows them. */
  readonly named: ReadonlyMap<string, readonly string[]>;
  readonly everywhere: readonly string[];
}
const references = new WeakMap<ts.Program, References>();

function referencesOf(program: CompilerProgram): References {
  const known = references.get(program);
  if (known) return known;
  const edges = new Map<string, { at: number; index: number; to: string }[]>();
  const everywhere = EVERYWHERE.map((): string[] => []);
  for (const [to, reasons] of program.getFileIncludeReasons())
    for (const { kind, file, index } of reasons ?? []) {
      const at = FOLLOWED.indexOf(kind);
      if (EVERYWHERE.includes(kind))
        everywhere[EVERYWHERE.indexOf(kind)]!.push(to);
      if (at < 0 || file === undefined) continue;
      const list = edges.get(file) ?? [];
      list.push({ at, index: index!, to });
      edges.set(file, list);
    }
  const named = new Map(
    [...edges].map(([from, list]) => [
      from,
      list.sort((a, b) => a.at - b.at || a.index - b.index).map(({ to }) => to),
    ]),
  );
  const found = { named, everywhere: everywhere.flat() };
  references.set(program, found);
  return found;
}

/**
 * The files a program of these roots alone would hold, in its order: each
 * after the files it names, the default libraries first.
 */
export function filesFrom(
  program: ts.Program,
  roots: readonly string[],
): ts.SourceFile[] {
  const compiler = program as CompilerProgram;
  const { named, everywhere } = referencesOf(compiler);
  const seen = new Set<string>();
  const found: ts.SourceFile[] = [];
  // Without recursion: a chain of imports can be longer than the stack.
  const follow = (start: string) => {
    const open = [{ path: start, next: 0 }];
    if (seen.has(start)) return;
    seen.add(start);
    for (let top = open.at(-1); top; top = open.at(-1)) {
      const to = named.get(top.path)?.[top.next++];
      if (to === undefined) {
        const file = compiler.getSourceFileByPath(top.path);
        if (file) found.push(file);
        open.pop();
      } else if (!seen.has(to)) {
        seen.add(to);
        open.push({ path: to, next: 0 });
      }
    }
  };
  for (const root of roots) {
    const file = program.getSourceFile(root);
    if (file) follow(pathOf(file));
  }
  for (const path of everywhere) follow(path);
  const isLibrary = (file: ts.SourceFile) =>
    program.isSourceFileDefaultLibrary(file);
  const libraries = new Set(found.filter(isLibrary));
  return [
    ...program.getSourceFiles().filter((file) => libraries.has(file)),
    ...found.filter((file) => !libraries.has(file)),
  ];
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
  const files = filesFrom(program, project.roots);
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
