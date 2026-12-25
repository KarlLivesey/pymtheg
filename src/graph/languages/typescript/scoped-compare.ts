// SPDX-License-Identifier: MIT
// One program that loads an edited file, compared before and after the edit:
// whether anything another file reads there of the edited one is otherwise.
// By the process of the edit, or by a worker of it (scoped-workers.ts).
import ts from "typescript";
import { dropTouching } from "./added-types.js";
import { moduleKindOf, statistics } from "./analysis-common.js";
import type { Session } from "./analysis-session.js";
import { assumedReaches, reachText } from "./assumption-reach.js";
import { parsedWithinLimit } from "./nesting-limit.js";
import {
  fromVirtual,
  toVirtual,
  type ProjectGroup,
  type ProjectModel,
} from "./project.js";
import { checkerSurface } from "./scoped.js";
import { touchedFiles } from "./touched-files.js";

export const CHECKER_SURFACE = "checker surface";
export const OTHER_NAME = "a loading program knows the file by another name";

/** The edit whose programs are compared. */
export interface ComparedEdit {
  readonly path: string;
  /** The file's text before the edit; the model holds the one after it. */
  readonly before: string;
  /** Whether the files that can see the edited one are analysed again: what
   * they read of it through the checker may then differ. */
  readonly followed: boolean;
  /** Files whose stored result no program compared may load. */
  readonly outside: readonly string[];
  /** How much the compiler may make for one description of the file. */
  readonly instantiations: number;
}
/** What a comparison found. */
export interface Comparison {
  /** Why the program could read the edited file otherwise, if it could. */
  readonly changed: string | undefined;
  /** The failed files the program asked for. */
  readonly asked: readonly string[];
}

/** Whether a program knows the edited file by another name than its own: what
 * sees it by that name is not followed. */
export const namedOtherwise = (
  model: ProjectModel,
  path: string,
  group: ProjectGroup,
  program: ts.Program,
): boolean =>
  !!group.options.preserveSymlinks &&
  program
    .getSourceFiles()
    .some(
      ({ fileName }) =>
        fileName !== toVirtual(path) &&
        model.realName(group, fileName) === toVirtual(path),
    );

/** The program `now`, made with `made`, with the previous text of a file. */
const programBefore = (
  now: ts.Program,
  made: ts.CreateProgramOptions & { host: ts.CompilerHost },
  file: string,
  text: string,
) =>
  ts.createProgram({
    ...made,
    oldProgram: now,
    host: {
      ...made.host,
      getSourceFile: (name, version, onError, create) =>
        // The host caches what it parsed, so the other files are the
        // same objects (never a program's project-reference redirect).
        name === file
          ? parsedWithinLimit(name, text, version, true)
          : made.host.getSourceFile(name, version, onError, create),
    },
  });

/** The checkout files that the edit touches in one group's program, by its
 * declarations; undefined where they do not tell (touched-files.ts). */
export function touchedIn(
  model: ProjectModel,
  { path, before: earlierText, instantiations }: ComparedEdit,
  group: ProjectGroup,
): Set<string> | undefined {
  const file = toVirtual(path);
  const made = {
    rootNames: group.roots,
    options: group.options,
    host: model.host(group),
    ...(group.references?.length
      ? { projectReferences: group.references }
      : {}),
  };
  const now = ts.createProgram(made);
  const { text } = model.renamesOf(path, earlierText);
  const before = programBefore(now, made, file, text);
  const inferred = (program: ts.Program, name: string) => {
    try {
      return checkerSurface(
        program,
        program.getTypeChecker(),
        name,
        instantiations,
      );
    } catch {
      // A file it was binding is not used again.
      model.forgetParses();
      return undefined;
    }
  };
  const touched = touchedFiles({
    before,
    now,
    file,
    inferredSame(name) {
      const old = inferred(before, name);
      return old !== undefined && old === inferred(now, name);
    },
  });
  return (
    touched &&
    new Set(
      [...touched].flatMap((name) => {
        const own = fromVirtual(name);
        return own === undefined ? [] : [own];
      }),
    )
  );
}

/** Compares programs of `model`, one group at a time; `sessionOf` gives the
 * program that extracted a group's files, which it starts from. */
export function programComparison(
  model: ProjectModel,
  {
    path,
    before: earlierText,
    followed,
    outside,
    instantiations,
  }: ComparedEdit,
  sessionOf: (group: ProjectGroup) => Session | undefined = () => undefined,
): (group: ProjectGroup) => Comparison {
  const virtual = toVirtual(path);
  const renamed = model.renamesOf(path, earlierText);
  /** The model as it was with the file's previous text. */
  const earlierModel = {
    ...model,
    renames: new Map(model.renames).set(path, renamed),
  };
  return (group) => {
    let asked: readonly string[] = [];
    return { changed: changeIn(), asked };

    function changeIn(): string | undefined {
      const session = sessionOf(group);
      const host = session?.host ?? model.host(group);
      const options = {
        rootNames: group.roots,
        options: group.options,
        ...(group.references?.length
          ? { projectReferences: group.references }
          : {}),
      };
      const now = ts.createProgram({
        ...options,
        host,
        ...(session ? { oldProgram: session.program } : {}),
      });
      if (group.added?.length) {
        now.getTypeChecker();
        if (dropTouching(group, now)) return "type packages";
      }
      if (namedOtherwise(model, path, group, now)) return OTHER_NAME;
      if (outside.some((other) => now.getSourceFile(toVirtual(other))))
        return "a loading program loads a result it cannot stand on";
      asked = [...model.requested(host)];
      if (!now.getSourceFile(virtual)) return "a loading program";
      const before = programBefore(
        now,
        { ...options, host },
        virtual,
        renamed.text,
      );
      statistics.surfacePrograms += 2;
      return changeBetween(before, now, host);
    }

    function changeBetween(
      before: ts.Program,
      now: ts.Program,
      host: ts.CompilerHost,
    ): string | undefined {
      // program-reader: loaded-by (scoped-readers.ts PROGRAM_READERS)
      const beforeFiles = before.getSourceFiles();
      const nowFiles = now.getSourceFiles();
      if (
        beforeFiles.length !== nowFiles.length ||
        beforeFiles.some(
          (file, index) => file.fileName !== nowFiles[index]?.fileName,
        )
      )
        return "a loading program changed files";
      if (!followed) {
        const surface = (program: ts.Program) =>
          checkerSurface(
            program,
            program.getTypeChecker(),
            virtual,
            instantiations,
          );
        try {
          const old = surface(before);
          if (old === undefined || old !== surface(now)) return CHECKER_SURFACE;
        } catch {
          // A file it was binding is not used again.
          model.forgetParses();
          return "checker threw";
        }
      }
      if (
        moduleKindOf(before.getSourceFile(virtual)) !==
        moduleKindOf(now.getSourceFile(virtual))
      )
        return "module kind";
      // Which files the program's assumptions reach decides their links'
      // labels (assumption-reach.ts), and the edit can add an import.
      return reachText(assumedReaches(now, host, model)) ===
        reachText(assumedReaches(before, host, earlierModel))
        ? undefined
        : "what an assumption reaches";
    }
  };
}
