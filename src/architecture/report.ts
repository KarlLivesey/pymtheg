// SPDX-License-Identifier: MIT
/** What is happening with a project, for somebody who was away: what waits for
 * them, how far it is, what is stuck, what comes next, and what happened since
 * they last read this. All of it is counted from the plan, the code and Git
 * at that moment; nobody writes it. How it is said is reporting/report-lines.ts. */
import type { DatabaseSync as Database } from "node:sqlite";
import { midnightBefore, dayName, moment } from "../shared/said-time.js";
import {
  sentencesOf,
  versionName,
  type Standing,
} from "../shared/project-sentence.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { happened, type Happened } from "./happened.js";
import type { PlanCode } from "./plan-code.js";
import { openWaits, planBuildOrder } from "./plan-next.js";
import { withPlan } from "./plan-snapshot.js";
import { PlanVersionError } from "./plan-versions.js";
import type { PlanReading } from "./plan-version-shape.js";
import * as table from "./plan-versions-table.js";
import { chunks } from "./view.js";
import { howFar, planVersionStatus } from "./plan-version-status.js";
import { listQuestions, type QuestionList } from "./questions-list.js";
import type { You } from "./questions-read.js";
import { isFeedback } from "./question-talk-files.js";
import { readingPoint, type ReadingPoint } from "./report-point.js";

/** At most so many of a kind; how many there are is always said. */
const mostOfAKind = 5;

/** From when it looks back, and why from there. */
export interface Since {
  at: string;
  because: "read" | "first-look" | "asked";
  /** "since yesterday, 17:40". */
  said: string;
  /** Nothing has happened since this was read last, at that time: so it still
   * looks back to before that. */
  nothingSince?: string;
}
export interface Shown<T> {
  total: number;
  items: T[];
}
export interface Waits {
  question: string;
  title: string;
  /** Records that wait until it is settled. */
  holdsUp?: number;
  by?: string;
  waitsFor?: string;
}
export type Stuck =
  | ({ of: "question" } & Waits)
  /** They wait for each other. */
  | { of: "cycle"; records: string[] }
  /** It was built, and its code is gone. */
  | { of: "code-gone"; record: string; title: string };
export interface ProjectReport {
  sentence: string;
  since: Since;
  forYou: Shown<Waits>;
  /** The open version, or the last one. */
  version?: {
    id: string;
    title: string;
    open: boolean;
    /** Those in it still, and of them the ones that are done. */
    total: number;
    done: number;
    /** Of what is left: what can be built now. */
    canBuild: number;
    /** And the questions among it. */
    toAnswer: number;
    /** Whose code is gone, or could not be checked. */
    unchecked: number;
  };
  /** All records of the plan, whichever version they are in. */
  records: number;
  stuck: Shown<Stuck>;
  /** What can be started, in the plan's order. */
  comingNext: Shown<{ record: string; title: string }>;
  /** Counted since then; the newest of each kind. */
  happened: Omit<Happened, "since">;
}

/** When a version was started, as this machine recorded it. */
function startOf(db: Database, version: string): string | undefined {
  if (!table.hasPlanVersionTables(db)) return undefined;
  const row = db
    .prepare(
      `SELECT json_extract(c.body, '$.time') AS time
         FROM shared_record_ids r, recorded_changes c
        WHERE r.kind = 'plan-version' AND r.key = ? AND json_valid(c.body)
          AND EXISTS (SELECT 1 FROM json_each(c.body, '$.changes')
                       WHERE json_extract(value, '$.record') = r.id
                         AND json_extract(value, '$.before') IS NULL)
        ORDER BY c.sequence LIMIT 1`,
    )
    .get(version);
  return typeof row?.time === "string" ? row.time : undefined;
}

/** `yesterday`, `2026-12-20` or a version: `v2`. */
async function askedSince(
  input: CodeLinkOptions,
  given: string,
  now: Date,
): Promise<Since> {
  const refuse = (why: string) => new PlanVersionError("invalid-input", why);
  const text = given.trim(),
    daysAgo = ["today", "yesterday"].indexOf(text.toLowerCase());
  const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text) ?? [];
  if (daysAgo >= 0 || year) {
    const from =
      daysAgo >= 0
        ? midnightBefore(now, daysAgo)
        : new Date(Number(year), Number(month) - 1, Number(day));
    if (year && from.getDate() !== Number(day))
      throw refuse(`There is no day ${text}.`);
    if (from > now) throw refuse(`${text} is still to come.`);
    const name = dayName(from, now);
    return {
      at: from.toISOString(),
      because: "asked",
      said: name === "today" ? name : `since ${name}`,
    };
  }
  const found = await orNoPlan(
    withPlan(
      { ...input, noSync: true, storedGraph: true, orEmpty: true },
      false,
      ({ db }) =>
        table.hasPlanVersionTables(db)
          ? {
              isThere: !!db
                .prepare("SELECT 1 FROM plan_versions WHERE id = ?")
                .get(text),
              at: startOf(db, text),
            }
          : undefined,
    ),
  );
  if (!found?.isThere)
    throw refuse(
      `${text} is no version of this plan and no day. Give a version, yesterday, or a day like 2026-12-20.`,
    );
  if (!found.at)
    throw refuse(
      `When ${text} was started is not kept on this machine. Give a day like 2026-12-20.`,
    );
  return {
    at: found.at,
    because: "asked",
    said: `since ${text} was started, ${dayName(new Date(found.at), now)}`,
  };
}

type Counted = Omit<Happened, "since">;
const kinds = ["built", "changes", "answered", "resolved"] as const;
const countsIn = (found: Counted, kind: (typeof kinds)[number]) => {
  const one = found[kind];
  return "counts" in one ? one.counts : undefined;
};
const sum = (counts: readonly number[] = []) =>
  counts.reduce((a, b) => a + b, 0);
/** The same as one number for each kind, from the first of the times on or
 * from `from`, the last of them. */
function inOne(found: Happened, from?: string): Counted {
  const { since, built, changes, answered, resolved } = found,
    first = from ?? since;
  const one = <T extends { counts: number[]; latest: { at: string }[] }>(
    all: T,
  ): T => ({
    ...all,
    counts: [sum(from === undefined ? all.counts : all.counts.slice(-1))],
    latest: all.latest.filter(({ at }) => at >= first),
  });
  return {
    built: "counts" in built ? one(built) : built,
    changes: "counts" in changes ? one(changes) : changes,
    answered: one(answered),
    resolved: "counts" in resolved ? one(resolved) : resolved,
  };
}

/** What happened since whoever reads it last read, and from where the next
 * report looks back once this one was read. */
async function sinceLastRead(
  input: CodeLinkOptions,
  root: string,
  person: string,
  now: Date,
): Promise<{ since: Since; found: Counted; point: ReadingPoint }> {
  const known = readingPoint(root, person),
    first = midnightBefore(now, 6).toISOString();
  // One from a clock that was ahead tells nothing.
  const point =
    known && known.from <= known.read && known.read < now.toISOString()
      ? known
      : undefined;
  const bounds = point
    ? point.from < point.read
      ? [point.from, point.read]
      : [point.read]
    : [first];
  const found = await happened({ ...input, bounds, most: mostOfAKind });
  const shownOf = (one: Counted) =>
    Object.fromEntries(kinds.map((kind) => [kind, sum(countsIn(one, kind))]));
  const read = now.toISOString();
  if (!point)
    return {
      since: { at: first, because: "first-look", said: "in the last 7 days" },
      found: inOne(found),
      point: { from: first, wasRead: false, read, shown: shownOf(found) },
    };
  const isNew = kinds.some((kind) => countsIn(found, kind)?.at(-1)),
    // Brought by Git say, with a day from before: it was not shown yet.
    isLate = kinds.some(
      (kind) =>
        sum(countsIn(found, kind)?.slice(0, -1)) > (point.shown[kind] ?? 0),
    );
  if (isNew && !isLate) {
    const newer = inOne(found, point.read);
    return {
      since: {
        at: point.read,
        because: "read",
        said: `since ${moment(point.read, now)}`,
      },
      found: newer,
      point: { from: point.read, wasRead: true, read, shown: shownOf(newer) },
    };
  }
  return {
    since: {
      at: point.from,
      because: point.wasRead ? "read" : "first-look",
      said: `since ${point.wasRead ? moment(point.from, now) : dayName(new Date(point.from), now)}`,
      ...(isNew || isLate ? {} : { nothingSince: point.read }),
    },
    found: inOne(found),
    point: { ...point, read, shown: shownOf(found) },
  };
}

const waitsOf = (list: QuestionList, take: number): Waits[] =>
  list.items.slice(0, take).map((row) => ({
    question: row.question,
    title: row.title,
    ...(row.waitsFor ? { waitsFor: row.waitsFor } : {}),
    ...(row.kind === "feedback"
      ? { by: row.last?.by.name ?? row.by.name }
      : {
          ...(row.holdsUp ? { holdsUp: row.holdsUp } : {}),
          ...(row.askedBy ? { by: row.askedBy } : {}),
        }),
  }));

export interface ReportInput extends CodeLinkOptions {
  root: string;
  /** Whoever reads it. */
  you: You;
  /** A day or a version, instead of when they last read. */
  since?: string | undefined;
  now?: Date;
}
/** The group of the open version with most records that wait for answers to
 * these questions: each by the first question it waits for. */
function heldGroup(
  db: Database,
  plan: PlanReading,
  code: PlanCode,
  questions: ReadonlySet<string>,
): Standing["held"] {
  const open = table.openVersion(db)?.id;
  if (open === undefined) return undefined;
  const isQuestion = (id: string) =>
    plan.records.progressFacts(id)?.kind === "question";
  const waiting = new Map<string, string>();
  for (const [item, on] of openWaits(db, plan, code)) {
    // Most wait for none of yours: only then is it looked at.
    if (![...on.keys()].some((id) => questions.has(id))) continue;
    const first = [...on.keys()].find(isQuestion);
    if (first !== undefined && questions.has(first) && !isQuestion(item))
      waiting.set(item, first);
  }
  const groups = new Map<string, string[]>();
  for (const chunk of chunks(waiting.keys()))
    for (const [item, { group }] of table.entriesOf(db, open, chunk))
      if (group)
        groups.set(group, [...(groups.get(group) ?? []), waiting.get(item)!]);
  const [most] = [...groups].sort(([, a], [, b]) => b.length - a.length);
  return (
    most && {
      group: most[0],
      records: most[1].length,
      answers: new Set(most[1]).size,
    }
  );
}
/** What a project says that has no plan yet: nothing, and no refusal. */
const orNoPlan = <T>(read: Promise<T>): Promise<T | undefined> =>
  read.catch((error: unknown) => {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return undefined;
    throw error;
  });
/** The report, and from where the next one looks back: to be kept once this
 * one was read (`keepReadingPoint`), and only then. */
export async function projectReport(
  input: ReportInput,
): Promise<{ report: ProjectReport; point?: ReadingPoint }> {
  const { you, since: asked, now = new Date(), ...given } = input;
  // The code is looked at once; all that follows reads the same.
  const status = await orNoPlan(
    planVersionStatus({
      ...given,
      toBuildOnly: true,
      limit: 1,
      versionsLimit: 1,
    }),
  );
  const common = {
    ...given,
    noSync: true,
    designLoaded: true,
    ...(given.noSync ? {} : { storedGraph: true }),
  };
  let since: Since, found: Counted, point: ReadingPoint | undefined;
  if (asked === undefined)
    ({ since, found, point } = await sinceLastRead(
      common,
      given.root,
      you.name ?? "",
      now,
    ));
  else {
    since = await askedSince(common, asked, now);
    found = inOne(
      await happened({ ...common, bounds: [since.at], most: mostOfAKind }),
    );
  }
  const ready = (limit: number, work?: "answer") =>
    orNoPlan(
      planBuildOrder({
        ...common,
        startFirst: true,
        readiness: "ready",
        limit,
        ...(work ? { work } : {}),
      }),
    );
  // A question is answered, not started: it stands with whom it is for.
  const toAnswer = (await ready(1, "answer"))?.ready ?? 0;
  const [mine, order] = await Promise.all([
    listQuestions({ ...common, you, limit: mostOfAKind, withYours: true }),
    ready(mostOfAKind + toAnswer),
  ]);
  const facts = await orNoPlan(
    withPlan({ ...common, orEmpty: true }, false, ({ db }, plan, code) => ({
      records: plan.records
        .kindStatusCounts()
        .reduce((n, { count }) => n + count, 0),
      held: mine.yours?.length
        ? heldGroup(
            db,
            plan,
            code,
            new Set(mine.yours.map(({ question }) => question)),
          )
        : undefined,
    })),
  );
  const canBuild = (order?.ready ?? 0) - toAnswer;
  const feedback = (mine.yours ?? []).filter(({ said }) =>
      isFeedback(said.split(" ")[0]!),
    ).length,
    questions = mine.waitsForYou - feedback;
  // What others are asked is stuck only where work waits for it. In the list
  // they come after your own, those that hold up most first.
  const others = mine.waitsForOthers
    ? await listQuestions({
        ...common,
        you,
        only: "questions",
        offset: questions,
        limit: mine.waitsForOthers,
      })
    : undefined;
  const held = (others ? waitsOf(others, others.waitsForOthers) : []).filter(
    ({ holdsUp }) => holdsUp,
  );
  const chosen = status?.version;
  const version = chosen
    ? {
        id: chosen.id,
        title: chosen.title,
        open: chosen.status === "open",
        ...howFar(chosen.progress),
        canBuild,
        toAnswer,
        unchecked: chosen.progress.unverified,
      }
    : undefined;
  const gone = chosen?.missingCode ?? [];
  const stuck: Stuck[] = [
    ...held.map((one) => ({ of: "question" as const, ...one })),
    ...(order?.cycles ?? []).map((records) => ({
      of: "cycle" as const,
      records,
    })),
    ...gone.map(({ item, title }) => ({
      of: "code-gone" as const,
      record: item,
      title,
    })),
  ];
  const report: ProjectReport = {
    sentence: sentencesOf({
      ...(version
        ? {
            version: {
              name: versionName(version),
              isOpen: version.open,
              total: version.total,
              done: version.done,
            },
          }
        : {}),
      waits: { questions, feedback },
      ...(facts?.held ? { held: facts.held } : {}),
    }).join(" "),
    since,
    forYou: {
      total: mine.waitsForYou,
      items: waitsOf(mine, Math.min(mine.waitsForYou, mostOfAKind)),
    },
    ...(version ? { version } : {}),
    records: facts?.records ?? 0,
    stuck: {
      total:
        held.length +
        (order?.cyclesTotal ?? 0) +
        (chosen?.missingCodeTotal ?? 0),
      items: stuck.slice(0, mostOfAKind),
    },
    comingNext: {
      total: canBuild,
      items: (order?.items ?? [])
        .filter(({ work }) => work !== "answer")
        .slice(0, mostOfAKind)
        .map(({ item, title }) => ({
          record: item,
          title,
        })),
    },
    happened: found,
  };
  return { report, ...(point ? { point } : {}) };
}
