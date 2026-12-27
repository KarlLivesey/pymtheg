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
import { hasCodeLinks } from "./plan-code.js";
import { planBuildOrder } from "./plan-next.js";
import { withPlan } from "./plan-snapshot.js";
import { PlanVersionError } from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { howFar, planVersionStatus } from "./plan-version-status.js";
import { listQuestions, type QuestionList } from "./questions-list.js";
import {
  heldUpBy,
  questionFrom,
  questionsElsewhere,
  reading,
  resting,
  type Reading,
  type You,
} from "./questions-read.js";
import { bare } from "./plan-records-read.js";
import {
  builtInWorktrees,
  lastSaidAt,
  saidSince,
  type SaidSince,
} from "./report-said.js";
import { recordsAbout, turnsOf } from "./question.js";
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
  /** So many more were not here at the last reading and have a day from before
   * it: they are among those since `from`. */
  late?: { count: number; from: string };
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
  /** Who spoke last, and with what: they ask back, or say it is resolved. */
  by?: string;
  does?: string;
  waitsFor?: string;
}
export type Stuck =
  | ({ of: "question" } & Waits)
  /** They wait for each other. */
  | { of: "cycle"; records: string[] }
  /** It was built, and its code is gone. */
  | { of: "code-gone"; record: string; title: string };
type InOne<T> = T extends { counts: number[] }
  ? Omit<T, "counts"> & { count: number }
  : T;
/** What happened in that time, with one number for each kind. */
export type Counted = {
  [Kind in Exclude<keyof Happened, "since">]: InOne<Happened[Kind]>;
};
export interface ProjectReport {
  sentence: string;
  since: Since;
  /** What agents wrote of their work since then. */
  said?: SaidSince;
  forYou: Shown<Waits> & {
    /** What cannot be read and may be for them: so much feedback, and the
     * folders of other worktrees. */
    unreadable?: { feedback: number; worktrees: readonly string[] };
  };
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
    /** Those that were answered in another worktree, whose plan has that
     * first. */
    answeredElsewhere: number;
    /** Built in another worktree, as the plan there said when an agent
     * reported it, and not here yet. */
    builtElsewhere?: { count: number; worktrees: string[] };
    /** Waiting for a question that was asked in another worktree (`Q1@work`). */
    waitsElsewhere?: { count: number; questions: string[] };
    /** That were built and whose code is gone. */
    codeGone: number;
    /** Others whose code could not be checked. */
    unchecked: number;
    /** Files that changed since the code was read: what is built is judged by
     * what they were. */
    staleFiles?: string[];
  };
  /** All of them, whichever version they are in. */
  recordsInPlan: number;
  stuck: Shown<Stuck>;
  /** What can be started, in the plan's order. */
  comingNext: Shown<{ record: string; title: string }>;
  /** Counted since then; the newest of each kind. */
  happened: Counted;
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
    if (
      year &&
      (from.getMonth() + 1 !== Number(month) || from.getDate() !== Number(day))
    )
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
      `When ${text} was started is not known here. Give a day like 2026-12-20.`,
    );
  return {
    at: found.at,
    because: "asked",
    said: `since ${text} was started, ${dayName(new Date(found.at), now)}`,
  };
}

const kinds = ["built", "changes", "answered", "resolved"] as const;
const countsIn = (found: Happened, kind: (typeof kinds)[number]) => {
  const one = found[kind];
  return "counts" in one ? one.counts : undefined;
};
const sum = (counts: readonly number[] = []) =>
  counts.reduce((a, b) => a + b, 0);
/** How many from `first` on, up to `end`, where each count begins at one of
 * `bounds`. */
const countFrom = (
  counts: readonly number[],
  bounds: readonly string[],
  first: string,
  end?: string,
) =>
  sum(
    counts.filter(
      (_, i) => bounds[i]! >= first && (end === undefined || bounds[i]! < end),
    ),
  );
/** The same from `first` on, with one number for each kind. */
function inOne(
  { built, changes, answered, resolved }: Happened,
  bounds: readonly string[],
  first: string,
  /** What has a day after it is told when that has come. */
  end: string,
): Counted {
  const one = <T extends { counts: number[]; latest: { at: string }[] }>({
    counts,
    ...all
  }: T) => ({
    ...all,
    count: countFrom(counts, bounds, first, end),
    latest: all.latest.filter(({ at }) => at >= first && at < end),
  });
  return {
    built: "counts" in built ? one(built) : built,
    changes: "counts" in changes ? one(changes) : changes,
    answered: one(answered),
    resolved: "counts" in resolved ? one(resolved) : resolved,
  };
}

/** How far back it is looked for what came late. */
const lateDays = 14;
/** What happened since whoever reads it last read, and from where the next
 * report looks back once this one was read. */
async function sinceLastRead(
  input: CodeLinkOptions,
  root: string,
  person: string,
  now: Date,
): Promise<{ since: Since; found: Counted; point: ReadingPoint }> {
  const read = now.toISOString(),
    known = readingPoint(root, person),
    // One from a clock that was ahead tells nothing.
    last = known && known.read < read ? known : undefined;
  const from = last?.from ?? midnightBefore(now, 6).toISOString(),
    base = midnightBefore(now, lateDays).toISOString();
  const bounds = [
    ...new Set([base, from, read, ...(last ? [last.base, last.read] : [])]),
  ].sort();
  const all = await happened({ ...input, bounds, most: mostOfAKind });
  const count = (kind: (typeof kinds)[number], first: string, end = read) =>
    countFrom(countsIn(all, kind) ?? [], bounds, first, end);
  // What is not known is left out: once it is, it was not told yet.
  const point = {
    read,
    base,
    known: Object.fromEntries(
      kinds.flatMap((kind) =>
        countsIn(all, kind) ? [[kind, count(kind, base)]] : [],
      ),
    ),
  };
  const back = (at: string) => inOne(all, bounds, at, read);
  if (!last)
    return {
      since: { at: from, because: "first-look", said: "in the last 7 days" },
      found: back(from),
      point: { ...point, from, wasRead: false },
    };
  const cameLate = sum(
    kinds.map((kind) =>
      Math.max(0, count(kind, last.base, last.read) - (last.known[kind] ?? 0)),
    ),
  );
  const isNew =
      cameLate > 0 ||
      kinds.some((kind) => count(kind, last.read) > 0) ||
      (lastSaidAt(root) ?? "") >= last.read,
    at = isNew ? last.read : last.from,
    wasRead = isNew || last.wasRead,
    late = !isNew
      ? last.late
      : cameLate
        ? { count: cameLate, from: last.base }
        : undefined;
  return {
    since: {
      at,
      because: wasRead ? "read" : "first-look",
      said: `since ${wasRead ? moment(at, now) : dayName(new Date(at), now)}`,
      ...(isNew ? {} : { nothingSince: last.read }),
      ...(late ? { late } : {}),
    },
    found: back(at),
    point: { ...point, from: at, wasRead, ...(late ? { late } : {}) },
  };
}

const waitsOf = (list: QuestionList, take: number): Waits[] =>
  list.items.slice(0, take).map((row) => ({
    question: row.question,
    title: row.title,
    ...(row.waitsFor ? { waitsFor: row.waitsFor } : {}),
    ...(row.kind === "feedback"
      ? {
          by: row.last?.by.name ?? row.by.name,
          ...(row.last?.does ? { does: row.last.does } : {}),
        }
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
/** The records that wait for answers to these questions, those behind them too,
 * as the list counts them (`holdsUp`); their group, where all are in one. */
function heldBy(now: Reading, questions: readonly string[]): Standing["held"] {
  const heldUp = heldUpBy(now),
    held = questions.map(heldUp).filter((ids) => ids.length),
    records = new Set(held.flat());
  if (!records.size) return undefined;
  const db = now.store!.db,
    open = table.openVersion(db)?.id,
    entries = open && table.entriesOf(db, open, [...records]);
  const groups = new Set(
    [...records].map((id) => (entries && entries.get(id)?.group) || ""),
  );
  const [group] = groups.size === 1 ? groups : [];
  return {
    ...(group ? { group } : {}),
    records: records.size,
    answers: held.length,
  };
}
/** How many records of the open version were built and lost their code. */
function codeGoneIn(now: Reading): number {
  const { store, code } = now,
    open = store && table.openVersion(store.db)?.id;
  if (!open || !code?.view) return 0;
  const gone: string[] = [];
  for (const { record, links } of code.records())
    if (links.some(({ state }) => state === "missing")) gone.push(bare(record));
  // As the version judges them: with other code left, one is built still.
  return resting(now, gone).filter(
    ({ record, state }) =>
      state === "unverified" && table.versionEntry(store.db, open, record),
  ).length;
}
/** What is not known of what is built. */
const codeOf = (
  { built }: Counted,
  staleFiles: readonly string[],
): Pick<NonNullable<Standing["version"]>, "code"> =>
  "unknown" in built
    ? { code: "not-read" }
    : staleFiles.length
      ? { code: "stale" }
      : {};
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
    const end = now.toISOString(),
      bounds = [since.at, end];
    const all = await happened({ ...common, bounds, most: mostOfAKind });
    found = inOne(all, bounds, since.at, end);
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
  const waiting = await ready(Number.MAX_SAFE_INTEGER, "answer"),
    questionsReady = waiting?.items.map(({ item }) => item) ?? [];
  const [mine, order] = await Promise.all([
    listQuestions({ ...common, you, limit: mostOfAKind, withYours: true }),
    ready(mostOfAKind + questionsReady.length),
  ]);
  const facts = await reading(common, (now) => ({
    records: now.plan.records
      .kindStatusCounts()
      .reduce((n, { count }) => n + count, 0),
    held: mine.yours?.length
      ? heldBy(
          now,
          mine.yours.map(({ question }) => question),
        )
      : undefined,
    // An open question of another worktree is about records of this plan too.
    asksElsewhere: questionsElsewhere(now).flatMap(
      ({ stands, asked, answers, record }) => {
        const records =
          stands === "waits" ? recordsAbout(turnsOf(asked, answers)) : [];
        return records.length ? [{ question: record.id, records }] : [];
      },
    ),
    codeGone: codeGoneIn(now),
    restsOnReadCode:
      !!now.code?.graph && !!now.store && hasCodeLinks(now.store.db),
    // Only what another checkout says: one that is settled here and planned
    // again is still to answer.
    answeredElsewhere: questionsReady.filter((id) => {
      const { stands, isNews, owner } = questionFrom(
        now,
        now.plan.records.record(id)!,
      );
      return stands === "answered" && (isNews || !!owner);
    }).length,
  }));
  const said = await saidSince({
    ...common,
    since: since.at,
    most: mostOfAKind,
  });
  // What is built in another worktree already, or waits for a question asked
  // there, cannot be started here.
  const built = await builtInWorktrees(common),
    asks = facts.asksElsewhere.filter(({ records }) =>
      records.some((id) => !built.has(id)),
    ),
    waits = new Set(asks.flatMap(({ records }) => records));
  const startable =
    built.size || waits.size ? await ready(Number.MAX_SAFE_INTEGER) : order;
  const open = (startable?.items ?? []).filter(({ work }) => work !== "answer"),
    builtThere = open.filter(({ item }) => built.has(item)),
    waitsThere = open.filter(({ item }) => waits.has(item) && !built.has(item)),
    toStart = open.filter(({ item }) => !waits.has(item) && !built.has(item));
  const canBuild =
    (order?.ready ?? 0) -
    questionsReady.length -
    builtThere.length -
    waitsThere.length;
  const feedback = (mine.yours ?? []).filter((one) => one.isFeedback).length,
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
  const { answeredElsewhere } = facts,
    codeGone = chosen?.status === "open" ? facts.codeGone : 0,
    // Changed since it was read is only what was read.
    staleFiles = (facts.restsOnReadCode && status?.graph?.staleFiles) || [];
  const version = chosen
    ? {
        id: chosen.id,
        title: chosen.title,
        open: chosen.status === "open",
        ...howFar(chosen.progress),
        canBuild,
        toAnswer: questionsReady.length - answeredElsewhere,
        answeredElsewhere,
        ...(builtThere.length
          ? {
              builtElsewhere: {
                count: builtThere.length,
                worktrees: [
                  ...new Set(builtThere.map(({ item }) => built.get(item)!)),
                ].sort(),
              },
            }
          : {}),
        ...(waitsThere.length
          ? {
              waitsElsewhere: {
                count: waitsThere.length,
                questions: asks.map(({ question }) => question).sort(),
              },
            }
          : {}),
        codeGone,
        unchecked: chosen.progress.unverified - codeGone,
        ...(staleFiles.length ? { staleFiles } : {}),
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
  const unreadable = mine.unreadable?.length ?? 0,
    worktrees = mine.unread ?? [];
  const report: ProjectReport = {
    sentence: sentencesOf({
      ...(version
        ? {
            version: {
              name: versionName(version),
              isOpen: version.open,
              total: version.total,
              done: version.done,
              ...codeOf(found, staleFiles),
            },
          }
        : {}),
      waits: {
        questions,
        feedback,
        ...(unreadable || worktrees.length ? { isPartly: true } : {}),
      },
      ...(facts.held ? { held: facts.held } : {}),
    }).join(" "),
    since,
    ...(said ? { said } : {}),
    forYou: {
      total: mine.waitsForYou,
      items: waitsOf(mine, Math.min(mine.waitsForYou, mostOfAKind)),
      ...(unreadable || worktrees.length
        ? { unreadable: { feedback: unreadable, worktrees } }
        : {}),
    },
    ...(version ? { version } : {}),
    recordsInPlan: facts.records,
    stuck: {
      total:
        held.length +
        (order?.cyclesTotal ?? 0) +
        (chosen?.missingCodeTotal ?? 0),
      items: stuck.slice(0, mostOfAKind),
    },
    comingNext: {
      total: canBuild,
      items: toStart.slice(0, mostOfAKind).map(({ item, title }) => ({
        record: item,
        title,
      })),
    },
    happened: found,
  };
  return { report, ...(point ? { point } : {}) };
}
