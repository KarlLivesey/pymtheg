// SPDX-License-Identifier: MIT
/** What agents say of their work: a sentence and some lines, each report a file
 * that is written once and never changed. They stay on this machine, out of
 * Git, together in the main checkout: an agent often works in a worktree that
 * is removed afterwards. Beside a line is kept what stood behind each thing it
 * names when it was written; what stands behind it now is looked up
 * (report-held.ts). */
import { randomInt, randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  gitDirectoryOf,
  otherCheckouts,
  workTreeRoot,
} from "../shared/git-folders.js";
import { linkedWorktree } from "../shared/linked-worktree.js";
import { keepOutOfGit } from "../storage/local.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { shortNames } from "./feedback-read.js";
import { bare } from "./plan-records-read.js";
import { withPlan } from "./plan-snapshot.js";
import { PlanVersionError } from "./plan-versions.js";
import { whoSchema, type Who } from "./question.js";
import {
  alphabet,
  readTalkFile,
  stamp,
  talkFolder,
  timeAfter,
} from "./question-talk-files.js";
import { reading, type Reading } from "./questions-read.js";
import { heldNow, isDone, type Held } from "./report-held.js";
import { isNoPlace, reports } from "./report-point.js";

/** The kinds of lines, in the order they are read. */
export const lineKinds = ["done", "inWork", "stuck", "next"] as const;
export type LineKind = (typeof lineKinds)[number];
export const mostLines = 12;

/** In one line, and with nothing in it that a terminal obeys or that turns the
 * direction of what comes after it: it is shown among our own words. */
const cleaned = (text: string) =>
  text
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
const words = z.string().transform(cleaned).pipe(z.string().min(1).max(200));
const names = z
  .array(z.string().transform(cleaned).pipe(z.string().min(1).max(300)))
  .max(10);
export const lineSchema = z.object({ words, about: names.optional() }).strict();
/** What somebody hands in. */
export const saidSchema = z
  .object({
    sentence: words,
    done: z.array(lineSchema).optional(),
    inWork: z.array(lineSchema).optional(),
    stuck: z.array(lineSchema).optional(),
    next: z.array(lineSchema).optional(),
  })
  .strict()
  .refine(
    (said) =>
      lineKinds.reduce((n, kind) => n + (said[kind]?.length ?? 0), 0) <=
      mostLines,
    `A report has at most ${mostLines} lines.`,
  );
export type Said = z.infer<typeof saidSchema>;

/** The branch that is checked out, from Git's own file. */
function branchOf(root: string): string | undefined {
  const tree = workTreeRoot(root),
    git = tree && gitDirectoryOf(tree);
  try {
    const [, branch] = git
      ? (/^ref: refs\/heads\/(.+)$/m.exec(
          readFileSync(join(git, "HEAD"), "utf8"),
        ) ?? [])
      : [];
    return branch && cleaned(branch).slice(0, 200);
  } catch (error) {
    if (isNoPlace(error)) return undefined;
    throw error;
  }
}
/** What somebody hands in, checked; refused in words. */
export function saidOf(given: unknown): Said {
  const { data, error } = saidSchema.safeParse(given);
  if (data) return data;
  const issue = error.issues[0]!,
    where = issue.path
      .map((step) =>
        typeof step === "number" ? `line ${step + 1}` : String(step),
      )
      .join(", ");
  const why =
    issue.code === "too_big"
      ? `has at most ${String(issue.maximum)}${issue.origin === "string" ? " characters" : ""}`
      : issue.code === "too_small"
        ? "is empty"
        : issue.code === "invalid_type"
          ? "is missing, or no text or list"
          : issue.message;
  throw new PlanVersionError(
    "invalid-input",
    `${where ? `${where} ` : ""}${why.replace(/\.$/, "")}. A report has a sentence and lists of lines (done, inWork, stuck, next), each {"words","about"}. Nothing was kept.`,
  );
}

const keptLine = z.object({
  words: z.string(),
  about: z.array(
    z.object({
      name: z.string(),
      was: z.looseObject({ state: z.string() }),
    }),
  ),
});
const keptSchema = z.object({
  by: whoSchema,
  at: z.iso.datetime(),
  /** The linked worktree it was written in, and its branch then. */
  worktree: z.string().optional(),
  branch: z.string().optional(),
  sentence: z.string(),
  done: z.array(keptLine),
  inWork: z.array(keptLine),
  stuck: z.array(keptLine),
  next: z.array(keptLine),
});
type Kept = z.infer<typeof keptSchema>;

/** A thing a line names, as it stood when that was written and stands now. */
export interface Named extends Held {
  name: string;
  /** How it stood then, where that was otherwise. */
  was?: Held;
}
export interface SaidLine {
  words: string;
  about: Named[];
}
export interface SaidHead {
  report: string;
  by: Who;
  at: string;
  /** The other worktree it was written in, and its branch then. */
  worktree?: string;
  branch?: string;
  /** That worktree is there no more. */
  isGone?: true;
  sentence: string;
}
export type SaidReport = SaidHead &
  Record<LineKind, SaidLine[]> & {
    /** Files that changed since the code was read: what is built is judged by
     * what they were. */
    staleFiles?: string[];
  };

const fileName = new RegExp(`^\\d{8}T\\d{9}Z-(p-[${alphabet}]{16})\\.json$`);
interface Place {
  root: string;
  /** Its short name. */
  report: string;
  file: string;
  folder: string;
}
/** Every report of the project, the newest first. Only their names are read. */
function places(root: string): Place[] {
  const found = new Map<string, { root: string; folder: string }>();
  for (const one of [root, ...otherCheckouts(root).others.map((o) => o.root)])
    try {
      const folder = talkFolder({ root: one, base: reports }, undefined, false);
      for (const file of folder === null ? [] : readdirSync(folder))
        if (fileName.test(file) && !found.has(file))
          found.set(file, { root: one, folder: folder! });
    } catch (error) {
      if (!isNoPlace(error)) throw error;
    }
  const called = (file: string) => fileName.exec(file)![1]!,
    names = shortNames([...found.keys()].map(called));
  return [...found]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([file, place]) => ({
      ...place,
      report: names.get(called(file))!,
      file,
    }));
}
const read = ({ folder, file }: Place): Kept | undefined =>
  keptSchema.safeParse(readTalkFile(folder, file)).data;
/** The linked worktrees that are there, by the names Git has for them. */
const linkedThere = (root: string) =>
  new Set(
    otherCheckouts(root).others.flatMap(
      (one) => linkedWorktree(one.root) ?? [],
    ),
  );
const headOf = (root: string, { report }: Place, one: Kept): SaidHead => ({
  report,
  by: one.by,
  at: one.at,
  ...(one.worktree === undefined || one.worktree === linkedWorktree(root)
    ? {}
    : {
        worktree: one.worktree,
        ...(one.branch === undefined ? {} : { branch: one.branch }),
        ...(linkedThere(root).has(one.worktree) ? {} : { isGone: true }),
      }),
  sentence: one.sentence,
});

/** Has the code read as it is now, unless that is not wanted; the files that
 * are not. */
const codeFirst = (input: CodeLinkOptions): Promise<string[]> =>
  withPlan(
    { ...input, orEmpty: true },
    false,
    (_store, _plan, code) => code.summary?.staleFiles ?? [],
  ).catch((error: unknown) => {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return [];
    throw error;
  });
const withStale = (said: SaidReport, staleFiles: string[]): SaidReport =>
  staleFiles.length ? { ...said, staleFiles } : said;

/** A report with what stands behind each thing it names, then and now. */
function heldAll(now: Reading, place: Place, one: Kept): SaidReport {
  const line = ({ words, about }: Kept["done"][number]): SaidLine => ({
    words,
    about: about.map(({ name, was }) => {
      const then = was as unknown as Held,
        held = heldNow(now, name, then);
      return {
        name,
        ...held,
        ...(then.state === held.state && then.status === held.status
          ? {}
          : { was: then }),
      };
    }),
  });
  return {
    ...headOf(now.root, place, one),
    done: one.done.map(line),
    inWork: one.inWork.map(line),
    stuck: one.stuck.map(line),
    next: one.next.map(line),
  };
}

export interface NotFitting {
  line: string;
  name: string;
  held: Held;
}
export type Written =
  | { kept: false; doNotFit: NotFitting[] }
  | {
      kept: true;
      /** It is what this one said last: nothing was written. */
      already: boolean;
      /** It could not be kept in the main checkout, and is gone with this
       * worktree. */
      goesWithWorktree?: true;
      said: SaidReport;
    };
/** Keeps what somebody says. If something under `done` does not stand so, or a
 * name leads nowhere, nothing is kept unless that was read before (`asItIs`). */
export async function writeReport(
  input: CodeLinkOptions & {
    by: Who;
    said: Said;
    asItIs?: boolean;
    now?: Date;
  },
): Promise<Written> {
  const staleFiles = await codeFirst(input);
  return reading(input, (now) => {
    const { said } = input,
      { root } = now,
      by = { ...input.by, name: cleaned(input.by.name).slice(0, 120) };
    if (!by.name)
      throw new PlanVersionError(
        "invalid-input",
        "Who says so? Give a name. Nothing was kept.",
      );
    if (!existsSync(join(root, ".pymtheg")))
      throw new PlanVersionError(
        "invalid-input",
        "This project was never set up, so there is nothing to hold a report against. Nothing was kept.",
      );
    const doNotFit: NotFitting[] = [];
    const held = (kind: LineKind) =>
      (said[kind] ?? []).map(({ words, about = [] }) => ({
        words,
        about: [...new Set(about)].map((name) => {
          const was = heldNow(now, name);
          if (
            ["absent", "no-line"].includes(was.state) ||
            (kind === "done" && !isDone(was))
          )
            doNotFit.push({ line: words, name, held: was });
          return { name, was: { ...was } };
        }),
      }));
    const lines = {
      done: held("done"),
      inWork: held("inWork"),
      stuck: held("stuck"),
      next: held("next"),
    };
    if (doNotFit.length && !input.asItIs) return { kept: false, doNotFit };
    const all = places(root),
      last = all
        .map((place) => ({ place, one: read(place) }))
        .find(({ one }) => one?.by.name === by.name && one.by.is === by.is);
    const worktree = linkedWorktree(root),
      branch = worktree === undefined ? undefined : branchOf(root);
    const kept: Kept = {
      by,
      at: timeAfter([last?.one?.at], input.now),
      ...(worktree === undefined ? {} : { worktree }),
      ...(branch === undefined ? {} : { branch }),
      sentence: said.sentence,
      ...lines,
    };
    if (
      last?.one &&
      isDeepStrictEqual({ ...last.one, at: "" }, { ...kept, at: "" })
    )
      return {
        kept: true,
        already: true,
        ...goesWith(last.place),
        said: withStale(heldAll(now, last.place, last.one), staleFiles),
      };
    const file = keep(root, kept),
      place = places(root).find((one) => one.file === file)!;
    return {
      kept: true,
      already: false,
      ...goesWith(place),
      said: withStale(heldAll(now, place, kept), staleFiles),
    };
  });
}

/** Whether it lies in a linked worktree, and is gone with that. */
const goesWith = ({ root }: Place) =>
  linkedWorktree(root) === undefined ? {} : { goesWithWorktree: true as const };

/** Writes it into the main checkout, or here where that cannot be. */
function keep(root: string, kept: Kept): string {
  const letters = Array.from(
      { length: 16 },
      () => alphabet[randomInt(alphabet.length)]!,
    ).join(""),
    file = `${stamp(kept.at)}-p-${letters}.json`;
  const main =
    kept.worktree === undefined
      ? undefined
      : // Not by its name: a linked worktree can be called main as well.
        otherCheckouts(root).others.find(
          (one) => linkedWorktree(one.root) === undefined,
        )?.root;
  const write = (into: string) => {
    const folder = talkFolder({ root: into, base: reports }, undefined, true)!,
      staged = join(folder, `.${randomUUID()}.tmp`);
    keepOutOfGit(folder);
    try {
      writeFileSync(staged, JSON.stringify(kept, null, 2) + "\n", {
        flag: "wx",
      });
      renameSync(staged, join(folder, file));
    } catch (error) {
      rmSync(staged, { force: true });
      throw error;
    }
  };
  if (main !== undefined && existsSync(join(main, ".pymtheg")))
    try {
      write(main);
      return file;
    } catch (error) {
      if (!isNoPlace(error)) throw error;
    }
  write(root);
  return file;
}

/** The one that is meant, by four letters of its name or more. */
export async function readReport(
  input: CodeLinkOptions & { report: string },
): Promise<SaidReport> {
  const staleFiles = await codeFirst(input);
  return reading(input, (now) => {
    const letters = input.report.trim().toLowerCase().replace(/^p-/, ""),
      called = `P-${letters.toUpperCase()}`,
      fits =
        letters.length < 4
          ? []
          : places(now.root).filter(({ file }) =>
              fileName.exec(file)![1]!.startsWith(`p-${letters}`),
            ),
      one = fits.length === 1 ? read(fits[0]!) : undefined;
    if (one) return withStale(heldAll(now, fits[0]!, one), staleFiles);
    throw new PlanVersionError(
      "item-not-found",
      fits.length > 1
        ? `${called} fits ${fits.length}: ${fits.map(({ report }) => report).join(", ")}.`
        : fits.length
          ? `${called} cannot be read.`
          : `There is no report ${called} on this machine.`,
      [called],
    );
  });
}

export interface ReportList {
  items: SaidHead[];
  total: number;
  nextOffset: number | null;
  /** So many of this page cannot be read. */
  unreadable: number;
}
export function listReports(
  root: string,
  { offset = 0, limit = 20 }: { offset?: number; limit?: number } = {},
): ReportList {
  const all = places(root),
    page = all.slice(offset, offset + limit),
    items = page.flatMap((place) => {
      const one = read(place);
      return one ? [headOf(root, place, one)] : [];
    });
  return {
    items,
    total: all.length,
    nextOffset: offset + limit < all.length ? offset + limit : null,
    unreadable: page.length - items.length,
  };
}

/** What was said since a time: the newest whole, of the others who and what. */
export interface SaidSince {
  newest: SaidReport;
  others: SaidHead[];
  othersTotal: number;
}
export const saidSince = (
  input: CodeLinkOptions & { since: string; most: number },
): Promise<SaidSince | undefined> =>
  reading(input, (now) => {
    const from = stamp(input.since),
      all = places(now.root).filter(({ file }) => file >= from),
      // One that cannot be read hides none of the others.
      at = all.findIndex((place) => read(place)),
      first = all[at],
      one = first && read(first);
    if (!one) return undefined;
    const rest = all.slice(at + 1);
    return {
      newest: heldAll(now, first, one),
      others: rest.slice(0, input.most).flatMap((place) => {
        const other = read(place);
        return other ? [headOf(now.root, place, other)] : [];
      }),
      othersTotal: rest.length,
    };
  });
/** So many of the newest are asked what was built elsewhere. */
const mostAsked = 50;
/** The records that agents reported as built from worktrees that are there
 * still, where the plan confirmed it then, and that are not built here: each
 * with its worktree. Whether a report was read says nothing of that. */
export const builtInWorktrees = (
  input: CodeLinkOptions,
): Promise<ReadonlyMap<string, string>> =>
  reading(input, (now) => {
    const found = new Map<string, string>();
    for (const place of places(now.root).slice(0, mostAsked)) {
      const one = read(place),
        said = one && heldAll(now, place, one);
      if (said?.worktree === undefined || said.isGone) continue;
      for (const kind of lineKinds)
        for (const { about } of said[kind])
          for (const { name, state, was } of about)
            if (
              state === "not-built" &&
              (was?.state === "built" || was?.state === "code-changed") &&
              !found.has(bare(name))
            )
              found.set(bare(name), said.worktree);
    }
    return found;
  });
/** When the newest that can be read was written. */
export const lastSaidAt = (root: string): string | undefined => {
  for (const place of places(root)) {
    const one = read(place);
    if (one) return one.at;
  }
  return undefined;
};
