// SPDX-License-Identifier: MIT
/** What happened in a project in a time: what was built, what reached its main
 * branch, which questions were answered and which feedback was resolved,
 * counted from what is recorded.
 * What nothing records is said to be unknown, and never counted as none.
 * Studio's Home reads it; it knows nothing of Studio. */
import type { DatabaseSync as Database } from "node:sqlite";
import { isFileError } from "../shared/file-errors.js";
import { readLocalTrust } from "../project/local-trust.js";
import { changesToMain, type MainChange } from "../shared/git-changes.js";
import { gitDirectoryOf, workTreeRoot } from "../shared/git-folders.js";
import { storagePath } from "../storage/local.js";
import { codeLinkMark } from "./code-link-changes.js";
import { projectRoot } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { becameNow, type Became } from "./feedback-read.js";
import {
  feedbackStanding,
  type FeedbackStanding,
} from "./feedback-resolved.js";
import { isBuiltKnown } from "./plan-code.js";
import { bare } from "./plan-records-read.js";
import { statusJudge } from "./plan-status.js";
import type { PlanVersionEntry } from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { talkName } from "./question-talk-files.js";
import { questionFields } from "./question.js";
import { ArchitectureConflict } from "./import-merge.js";
import {
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";
import { chunks } from "./view.js";

/** Counted between the times asked for: one number for each of them, up to the
 * next one, the last up to now. */
type Counts = number[];
export interface BuiltRecord {
  record: string;
  title: string;
  at: string;
}
export interface AnsweredQuestion {
  question: string;
  title: string;
  answer: string;
  by?: string;
  /** An agent told a person how it is: nobody decided that. */
  isTold?: true;
  at: string;
}
export interface ResolvedFeedback {
  question: string;
  title: string;
  /** The person who said so. */
  by: string;
  at: string;
  /** The record that came of it, as the plan shows that now. */
  became?: Became;
}
export interface Happened {
  /** The first of the times asked for. */
  since: string;
  /** Records with code of their own, each on the day it came to have it. */
  built:
    | {
        counts: Counts;
        latest: BuiltRecord[];
        /** Others may be built whose day is not known: they had code when they
         * came into the open version, and are built since it changed. */
        hasUndated: boolean;
      }
    | { unknown: "code-not-read" };
  changes:
    | {
        branch: string;
        counts: Counts;
        latest: MainChange[];
        knownFrom?: string;
      }
    | { unknown: "no-git" | "not-trusted" | "not-read" };
  answered: { counts: Counts; latest: AnsweredQuestion[] };
  /** Feedback a person has resolved, that is so still. */
  resolved:
    | {
        counts: Counts;
        latest: ResolvedFeedback[];
        /** What is open now, whenever it was said, and which of it longest. */
        open: {
          count: number;
          oldest?: { question: string; title: string; at: string };
        };
        /** So many more cannot be read: they are in none of these numbers. */
        unreadable?: number;
      }
    | { unknown: "not-read" };
}

const isIn = (at: string, bounds: readonly string[]) => at >= bounds[0]!;
function countsOf(times: readonly string[], bounds: readonly string[]): Counts {
  const counts = bounds.map(() => 0);
  for (const at of times) {
    const place = bounds.findLastIndex((bound) => at >= bound);
    if (place >= 0) counts[place]!++;
  }
  return counts;
}
const newest = <T extends { at: string }>(all: readonly T[], most: number) =>
  all
    .toSorted((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, most);

interface LinkedRecord {
  record: string;
  /** When it first had code, also by a link that is gone. */
  first: string;
  /** The links it has, and when each was made. */
  links: [id: string, created: string][];
}
/** Reading every link takes a while on a large plan: kept until one changes. */
const linked = new Map<string, LinkedRecord[]>();
const kept = 8;
/** The records that got a link since `from`. */
function linkedSince(db: Database, root: string, from: string): LinkedRecord[] {
  if (
    !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'code_links'").get()
  )
    return [];
  const mark = codeLinkMark(db),
    key = `${storagePath(root, "planning")} ${mark} ${from}`,
    known = mark === null ? undefined : linked.get(key);
  if (known) return known;
  const found = db
    .prepare(
      `SELECT json_extract(body, '$.record') AS record,
              MIN(json_extract(body, '$.created')) AS first,
              json_group_array(json_array(id, json_extract(body, '$.created'))) FILTER (WHERE removed = 0) AS links
         FROM code_links GROUP BY record
       HAVING MAX(CASE WHEN removed = 0 THEN json_extract(body, '$.created') END) >= ?`,
    )
    .all(from)
    .map((row) => ({
      record: bare(String(row.record)),
      first: String(row.first),
      links: JSON.parse(String(row.links)) as LinkedRecord["links"],
    }));
  if (mark !== null) {
    linked.set(key, found);
    if (linked.size > kept) linked.delete(linked.keys().next().value!);
  }
  return found;
}

function builtIn(
  { root, store, plan, code }: Reading,
  bounds: readonly string[],
  most: number,
): Happened["built"] {
  if (!store || !code)
    return { counts: countsOf([], bounds), latest: [], hasUndated: false };
  const { db } = store;
  if (!isBuiltKnown(db, !!code.graph)) return { unknown: "code-not-read" };
  const open = table.openVersion(db)?.id;
  let entries: ReadonlyMap<string, PlanVersionEntry> = new Map();
  const entryOf = (item: string) =>
    open === undefined
      ? undefined
      : (entries.get(item) ?? table.versionEntry(db, open, item));
  const judge = statusJudge(plan.records, code, entryOf);
  /** When a record that is built came to be so, where that has a day. */
  const builtAt = ({ record, first, links }: LinkedRecord) => {
    if (judge.progress(record) !== "built" || judge.because(record) !== "code")
      return undefined;
    const baseline = entryOf(record)?.baseline;
    if (!baseline) return first;
    // It had code when it came into the version. That it was built since is
    // told by a link made after; that its old code changed has no day.
    const isChanged = code
      .linksOf(record)
      .some(
        ({ id, fingerprint }) => id in baseline && baseline[id] !== fingerprint,
      );
    if (isChanged) return undefined;
    return links
      .flatMap(([id, created]) => (id in baseline ? [] : [created]))
      .sort()[0];
  };
  const found: { record: string; at: string }[] = [];
  for (const chunk of chunks(linkedSince(db, root, bounds[0]!))) {
    const ids = chunk.map(({ record }) => record);
    if (open !== undefined) entries = table.entriesOf(db, open, ids);
    judge.read(ids);
    for (const one of chunk) {
      const at = builtAt(one);
      if (at !== undefined && isIn(at, bounds))
        found.push({ record: one.record, at });
    }
  }
  return {
    counts: countsOf(
      found.map(({ at }) => at),
      bounds,
    ),
    latest: newest(found, most).map(({ record, at }) => ({
      record,
      title: plan.records.record(record)?.title ?? record,
      at,
    })),
    hasUndated:
      open !== undefined &&
      !!db
        .prepare(
          "SELECT 1 FROM plan_version_entries WHERE version = ? AND baseline IS NOT NULL LIMIT 1",
        )
        .get(open),
  };
}

function answeredIn(
  now: Reading,
  bounds: readonly string[],
  most: number,
): Happened["answered"] {
  const given: Question[] = [];
  for (const record of now.plan.records.ofKinds(questions)) {
    const { asked, answers } = questionFields(record);
    // Every answer it can have is in the plan here, in a checkout that did not
    // ask, or in the one that did.
    const { loose, owner } = now.checkouts().of(talkName(record.id, asked));
    const isRecent =
      answers.some(({ at }) => isIn(at, bounds)) ||
      loose.length > 0 ||
      owner !== undefined;
    if (isRecent) given.push(questionFrom(now, record));
  }
  const found = [...given, ...questionsElsewhere(now)].flatMap(
    ({ record, stands, answer }) =>
      stands === "answered" &&
      answer?.at !== undefined &&
      isIn(answer.at, bounds)
        ? [
            {
              question: record.id,
              title: record.title,
              answer: answer.title,
              ...(answer.by ? { by: answer.by.name } : {}),
              ...(answer.isTold ? { isTold: true as const } : {}),
              at: answer.at,
            },
          ]
        : [],
  );
  return {
    counts: countsOf(
      found.map(({ at }) => at),
      bounds,
    ),
    latest: newest(found, most),
  };
}

function resolvedIn(
  now: Reading,
  standing: FeedbackStanding | undefined,
  bounds: readonly string[],
  most: number,
): Happened["resolved"] {
  if (!standing) return { unknown: "not-read" };
  const { all, unreadable, names } = standing;
  const found = all.flatMap(({ resolved, ...one }) =>
    resolved && isIn(resolved.at, bounds) ? [{ ...one, ...resolved }] : [],
  );
  const open = all.filter((one) => !one.resolved),
    oldest = open.reduce<(typeof open)[number] | undefined>(
      (a, b) => (a && a.begun <= b.begun ? a : b),
      undefined,
    );
  return {
    counts: countsOf(
      found.map(({ at }) => at),
      bounds,
    ),
    latest: newest(found, most).map((one) => {
      const became = becameNow(now, one.became);
      return {
        question: names.get(one.folder)!,
        title: one.title,
        by: one.by,
        at: one.at,
        ...(became ? { became } : {}),
      };
    }),
    open: {
      count: open.length,
      ...(oldest
        ? {
            oldest: {
              question: names.get(oldest.folder)!,
              title: oldest.title,
              at: oldest.begun,
            },
          }
        : {}),
    },
    ...(unreadable ? { unreadable } : {}),
  };
}

async function changesIn(
  root: string,
  bounds: readonly string[],
  most: number,
  signal?: AbortSignal,
): Promise<Happened["changes"]> {
  const tree = workTreeRoot(root);
  if (!tree || !gitDirectoryOf(tree)) return { unknown: "no-git" };
  if ((await readLocalTrust(root))?.trust !== "trusted")
    return { unknown: "not-trusted" };
  const found = await changesToMain(root, bounds[0]!, most, signal);
  if (!found) return { unknown: "not-read" };
  const { times, ...rest } = found;
  return { ...rest, counts: countsOf(times, bounds) };
}

/** What happened since the first of `bounds` (ISO times in UTC, in order),
 * counted from each of them to the next, and the newest `most` of each kind:
 * of the changes to main also older ones. */
export async function happened(
  input: CodeLinkOptions & { bounds: readonly string[]; most: number },
): Promise<Happened> {
  const { bounds, most, signal } = input;
  if (!bounds.length) throw new Error("From when is not said.");
  const root = await projectRoot(input.root);
  const [planned, changes] = await Promise.all([
    feedbackStanding(root, signal)
      .catch((error: unknown) => {
        if (isFileError(error) || error instanceof ArchitectureConflict)
          return undefined;
        throw error;
      })
      .then((feedback) =>
        reading(input, (now) => ({
          built: builtIn(now, bounds, most),
          answered: answeredIn(now, bounds, most),
          resolved: resolvedIn(now, feedback, bounds, most),
        })),
      ),
    changesIn(root, bounds, most, signal),
  ]);
  return { since: bounds[0]!, ...planned, changes };
}
