// SPDX-License-Identifier: MIT
/** What a time did to each record of the plan. A line of plan-changes.ts is made
 * of this. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { ChangeCounts, ChangeKind } from "../shared/plan-changes.js";
import { object } from "../shared/guards.js";
import { unpackText } from "../storage/packed-text.js";
import { architectureLimits } from "./limits.js";
import { savesFrom } from "./plan-changes-known.js";
import { conversation, questionFields } from "./question.js";
import { isIdOfDecision } from "./questions-read.js";
import type { SaveRun } from "./save-runs.js";

/** So many records are counted, and then it is said that there are more. */
export const mostCounted = 1000;
/** A longer record is not sent for its line. */
const longestSent = 64 * 1024;
const namedFirst = 200;
export const newestSeq = Number.MAX_SAFE_INTEGER;
export const noCounts = (): ChangeCounts => ({
  ...{ new: 0, changed: 0, back: 0, gone: 0, passed: 0 },
  isMore: false,
});

/** What a time did to a record. */
interface Found {
  was: string | null | undefined;
  now: string | null;
  /** In how many saves. */
  times: number;
  change: ChangeKind;
}
interface Kept {
  checkpoint: string;
  change: string;
  body: unknown;
}
/** What is kept of each record: before the time that begins after `start`, in
 * it, and at its `end`. What a change is, is said once (`isChange`): the lines,
 * those of many at once and the counts all go by it. */
export function recordsReader(db: Database, start: number, end: number) {
  db.function("same_record", (now, before) =>
    text(now) === text(before) ? 1 : 0,
  );
  const latest = "ORDER BY seq DESC LIMIT 2",
    kept = "SELECT checkpoint, change, body FROM plan_record_history";
  const upTo = db.prepare(`${kept} WHERE id = ? AND seq <= ? ${latest}`),
    inTime = `FROM plan_record_history AS h WHERE h.id = ? AND h.seq > ${start} AND h.seq <= ${end} AND ${isChange("h")}`,
    times = db.prepare(`SELECT count(DISTINCT h.checkpoint) AS n ${inTime}`),
    first = db.prepare(`SELECT h.change ${inTime} ORDER BY h.seq LIMIT 1`),
    whole = db.prepare(
      `SELECT body FROM plan_record_history WHERE id = ? AND seq <= ${end} AND body IS NOT NULL ORDER BY seq DESC LIMIT 1`,
    ),
    changeAt = db.prepare(
      "SELECT change FROM plan_record_history WHERE seq = ?",
    ),
    sources = db.prepare(
      `SELECT c.source, l.ordinal ${savesFrom} WHERE c.id IN (SELECT h.checkpoint ${inTime})`,
    ),
    record = db.prepare(
      "SELECT title, kind FROM plan_records WHERE id = ? LIMIT 1",
    ),
    decided = db.prepare(
      "SELECT r.id FROM plan_record_links AS l JOIN plan_records AS r ON r.id = substr(l.target, 6) WHERE l.source = 'plan:' || ? AND l.kind = 'satisfies' AND r.kind = 'question'",
    ),
    alone = db.prepare(
      `SELECT 1 ${inTime} AND h.checkpoint NOT IN (SELECT checkpoint FROM plan_record_history WHERE id = ? AND seq > ${start} AND seq <= ${end}) LIMIT 1`,
    );
  // The last change of a record in the time: none of it comes after.
  const last = `FROM plan_record_history AS h WHERE h.seq > ${start} AND h.seq BETWEEN ? AND ? AND ${isChange("h")} AND NOT EXISTS (SELECT 1 FROM plan_record_history AS n WHERE n.id = h.id AND n.seq > h.seq AND n.seq <= ${end} AND ${isChange("n")})`;
  const text = (body: unknown) =>
    unpackText(body, architectureLimits.documentBytes);
  /** The record as a change left it: null where it was gone, undefined where
   * nothing is kept. A save that moves a record to another document writes it
   * twice, as removed and as added. */
  const stateAt = (id: string, seq: number): string | null | undefined => {
    const [last, before] = upTo.all(id, seq) as unknown as Kept[];
    if (!last) return undefined;
    if (last.body !== null) return text(last.body);
    return before?.checkpoint === last.checkpoint && before.body !== null
      ? text(before.body)
      : null;
  };
  /** As it was last, where it came and went. */
  const lastKept = (id: string) => {
    const body = whole.get(id)?.body;
    return body === undefined ? null : text(body);
  };
  /** A decision that an answer made or changed: its question says so. One that
   * somebody changed by itself as well is a change of its own. */
  const isToldByQuestion = (id: string) =>
    record.get(id)?.kind === "decision" &&
    decided
      .all(id)
      .map((question) => String(question.id))
      .some((one) => isIdOfDecision(id, one) && !alone.get(id, one));
  /** With `isEach` a decision too that its question tells of. */
  const read = (id: string, isEach = false) => {
    const n = Number(times.get(id)!.n);
    if (!n || (!isEach && isToldByQuestion(id))) return undefined;
    let was = stateAt(id, start);
    if (was === undefined && first.get(id)!.change === "added") was = null;
    const now = stateAt(id, end) ?? null;
    return { was, now, times: n, change: kindOf(was, now) };
  };
  const kindOf = (
    was: string | null | undefined,
    now: string | null,
  ): ChangeKind =>
    now === null
      ? was === null
        ? "passed"
        : "gone"
      : was === null
        ? "new"
        : was === now
          ? "back"
          : "changed";
  const titleOf = (id: string) => {
    const now = record.get(id)?.title;
    return typeof now === "string" ? now : undefined;
  };
  /** What it was called at the end of the time, however it is called since. */
  const titleLast = (id: string) => {
    const said = parsed(lastKept(id))?.title ?? titleOf(id);
    return typeof said === "string" ? said : id;
  };
  return {
    titleLast,
    title: (id: string) => titleOf(id.replace(/^plan:/, "")),
    /** The records whose last change is in a save, the last one first. */
    lastIn: (run: SaveRun, limit: number, before = newestSeq) =>
      take(lastOf(run, before), limit),
    isChangedIn: ({ begin, end }: SaveRun) =>
      !!db
        .prepare(
          `SELECT 1 FROM plan_record_history AS h WHERE h.seq BETWEEN ? AND ? AND ${isChange("h")} LIMIT 1`,
        )
        .get(begin, end),
    countIn: (run: SaveRun) =>
      take(lastOf(run, newestSeq), mostCounted + 1).length,
    change(id: string) {
      const found = read(id);
      return found && told(id, found);
    },
    /** The first and the last save of the time that changed it. */
    ends(id: string): { first: string; last: string } | undefined {
      const [first, last] = ["ASC", "DESC"].map(
        (way) =>
          db
            .prepare(
              `SELECT h.checkpoint ${inTime} ORDER BY h.seq ${way} LIMIT 1`,
            )
            .get(id)?.checkpoint,
      );
      return first === undefined
        ? undefined
        : { first: String(first), last: String(last) };
    },
    /** Each save that changed it, the newest first. */
    steps: (id: string, before: number, limit: number) =>
      (
        db
          .prepare(
            `SELECT h.checkpoint, min(h.seq) AS first, max(h.seq) AS last ${inTime} AND h.seq < ? GROUP BY h.checkpoint ORDER BY last DESC LIMIT ?`,
          )
          .all(id, before, limit) as unknown as {
          checkpoint: string;
          first: number;
          last: number;
        }[]
      ).map(({ checkpoint, first, last }) => {
        const before = stateAt(id, first - 1),
          isAdded =
            before === undefined && changeAt.get(first)?.change === "added",
          was = isAdded ? null : before,
          now = stateAt(id, last) ?? null,
          change = now === null ? "gone" : was === null ? "new" : "changed";
        return {
          checkpoint,
          first,
          ...told(id, { was, now, times: 1, change }),
        };
      }),
    counts: () => tally().counts,
    tally,
  };

  /** The record's line, and what else it speaks of. */
  function told(id: string, { was, now, times, change }: Found) {
    const [before, after] = [was, now].map(parsed),
      isLong = (was?.length ?? 0) + (now?.length ?? 0) > longestSent;
    const line = {
      title: titleLast(id),
      change,
      times,
      ...(isLong ? {} : { was: before, now: after }),
      ...answerIn(before, after),
    };
    return { line, mentions: isLong ? [] : mentions(before, after) };
  }
  /** Each record of the time once; with `isOther` every single one, and which of
   * those that are another now were changed by a save that it holds of. */
  function tally(isOther?: (source: string, ordinal: number) => boolean) {
    const counts = noCounts(),
      first: { id: string; title: string }[] = [],
      added: string[] = [];
    let n = 0,
      others = 0;
    for (const row of db
      .prepare(
        `SELECT DISTINCT h.id FROM plan_record_history AS h WHERE h.seq > ${start} AND h.seq <= ${end} AND ${isChange("h")}`,
      )
      .iterate()) {
      const id = String(row.id),
        found = read(id, !!isOther);
      if (!found) continue;
      const { change } = found,
        isAnother = change !== "back" && change !== "passed";
      // Going back is asked what would be different, and that alone.
      if (isOther && !isAnother) continue;
      if (++n > mostCounted) {
        counts.isMore = true;
        break;
      }
      counts[change]++;
      if (change === "new") added.push(id);
      if (
        isOther &&
        sources
          .all(id)
          .some(({ source, ordinal }) =>
            isOther(String(source), Number(ordinal)),
          )
      ) {
        others++;
        if (first.length < namedFirst) first.push({ id, title: titleLast(id) });
      }
    }
    return { counts, others, first, added };
  }
  function* lastOf(run: SaveRun, before: number) {
    for (const row of db
      .prepare(`SELECT h.id, h.seq ${last} AND h.seq < ? ORDER BY h.seq DESC`)
      .iterate(run.begin, run.end, before)) {
      const id = String(row.id);
      if (!isToldByQuestion(id)) yield { id, seq: Number(row.seq) };
    }
  }
}
function take<T>(from: Iterable<T>, limit: number): T[] {
  const found: T[] = [];
  for (const one of from) {
    if (found.length >= limit) break;
    found.push(one);
  }
  return found;
}
/** Whether a row of the history is a change of its record. A save that moves
 * one to another document writes it twice, as removed and as added: that is
 * none where it says the same as before, or where that is not known. */
const isChange = (row: string) => {
  const ofIt = `FROM plan_record_history AS o WHERE o.id = ${row}.id AND o.seq`,
    beside = `(SELECT max(o.seq) ${ofIt} < ${row}.seq), (SELECT min(o.seq) ${ofIt} > ${row}.seq)`,
    saved = `coalesce(${row}.body, p.body)`;
  // Mostly it is the same to the letter: only else is it unpacked (an OR would
  // work out both).
  const isSame = `coalesce((SELECT CASE WHEN ${saved} = b.body THEN 1 ELSE same_record(${saved}, b.body) END FROM plan_record_history AS b WHERE b.id = ${row}.id AND b.seq < min(${row}.seq, p.seq) AND b.body IS NOT NULL ORDER BY b.seq DESC LIMIT 1), 1)`;
  return `NOT (${row}.change IN ('added', 'removed') AND EXISTS (SELECT 1 FROM plan_record_history AS p WHERE p.seq IN (${beside}) AND p.checkpoint = ${row}.checkpoint AND p.change IN ('added', 'removed') AND p.change <> ${row}.change AND ${isSame}))`;
};

type Item = Record<string, unknown>;
const parsed = (body: string | null | undefined): Item | undefined => {
  if (!body) return undefined;
  const item: unknown = JSON.parse(body);
  return object(item) ? item : undefined;
};
/** What a record is part of and connected with, by their IDs. */
const mentions = (...items: (Item | undefined)[]): string[] =>
  items.flatMap((item) => [
    ...(typeof item?.parent === "string" ? [item.parent] : []),
    ...(Array.isArray(item?.links) ? item.links : []).flatMap(
      (link: unknown) =>
        object(link) && typeof link.target === "string" ? [link.target] : [],
    ),
  ]);
/** What was settled of a question in between; else how often something was said
 * to it, as by an offer: what was settled before then stands. */
function answerIn(
  before: Item | undefined,
  after: Item | undefined,
): { answer: { title: string; by: string } } | { said: number } | undefined {
  if (after?.kind !== "question") return undefined;
  const { asked, answers, isOther } = questionFields(after),
    known = questionFields(before ?? {}).answers.length;
  if (isOther || answers.length <= known) return undefined;
  const settled = conversation(asked, answers).settled;
  return settled?.isDecision && settled.turn > known
    ? {
        answer: {
          title: settled.title,
          by: answers[settled.turn - 1]?.by.name ?? "",
        },
      }
    : { said: answers.length - known };
}
