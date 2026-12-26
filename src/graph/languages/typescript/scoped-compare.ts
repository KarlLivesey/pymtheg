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
import { toVirtual, type ProjectGroup, type ProjectModel } from "./project.js";
import { checkerSurface } from "./scoped.js";
import { answeredUnseen, unseenEdit } from "./scoped-unseen.js";
import { projectRuns, sharedProjects } from "./shared-projects.js";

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

/** The fewest projects that are compared in one program: what it takes to find
 * out that they may be is more than comparing two or three. */
const LEAST_TOGETHER = 4;
/** The groups in runs, those that may share a program together. */
export function comparedTogether(
  model: ProjectModel,
  groups: readonly ProjectGroup[],
): (readonly ProjectGroup[])[] {
  if (groups.length < LEAST_TOGETHER) return groups.map((group) => [group]);
  const asked = new Set(groups);
  return projectRuns(model).flatMap((run) => {
    const members = run
      .map((index) => model.groups[index]!)
      .filter((group) => asked.has(group));
    return members.length < LEAST_TOGETHER
      ? members.map((group) => [group])
      : [members];
  });
}

/** Compares projects with `compare`, those together that a full analysis puts
 * into one program (shared-projects.ts): their files get the same answers
 * there, with the text after the edit and with the one before: an edit that is
 * compared for what its file says (not `followed`) changes no import of it and
 * nothing it declares for others, and the names of both texts are looked at. */
export const compareTogether =
  (
    model: ProjectModel,
    { path, before }: ComparedEdit,
    compare: (group: ProjectGroup) => Comparison,
  ): ((groups: readonly ProjectGroup[]) => Comparison) =>
  (groups) => {
    const asked = new Set<string>();
    const programs =
      groups.length < 2
        ? groups
        : sharedProjects(
            model,
            groups,
            parsedWithinLimit(
              toVirtual(path),
              model.renamesOf(path, before).text,
              ts.ScriptTarget.Latest,
            ),
          ).map(({ members, answers }) =>
            members.length > 1
              ? model.sharedGroup(members, answers)
              : members[0]!,
          );
    for (const program of programs) {
      const found = compare(program);
      for (const path of found.asked) asked.add(path);
      if (found.changed) return { changed: found.changed, asked: [...asked] };
    }
    return { changed: undefined, asked: [...asked] };
  };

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
      // The same program with the file's previous text.
      const before = ts.createProgram({
        ...options,
        oldProgram: now,
        host: {
          ...host,
          getSourceFile: (name, version, onError, create) =>
            // The host caches what it parsed, so the other files are the
            // same objects (never a program's project-reference redirect).
            name === virtual
              ? parsedWithinLimit(name, renamed.text, version, true)
              : host.getSourceFile(name, version, onError, create),
        },
      });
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
      const asked =
        !followed &&
        unseenEdit(before.getSourceFile(virtual)!, now.getSourceFile(virtual)!);
      const unseen =
        asked &&
        answeredUnseen(before.getTypeChecker(), asked[0]) &&
        answeredUnseen(now.getTypeChecker(), asked[1]);
      if (!followed && !unseen) {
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
      return reachText(assumedReaches(now, host, model, group)) ===
        reachText(assumedReaches(before, host, earlierModel, group))
        ? undefined
        : "what an assumption reaches";
    }
  };
}
