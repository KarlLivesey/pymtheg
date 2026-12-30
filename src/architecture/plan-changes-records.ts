// SPDX-License-Identifier: MIT
/** What a time did to each record of the plan. A line of plan-changes.ts is made
 * of this. */
import type { DatabaseSync as Database } from "node:sqlite";
import type {
  ChangeCounts,
  ChangeKind,
  RecordChange,
} from "../shared/plan-changes.js";
import { object } from "../shared/guards.js";
import { unpackText } from "../storage/packed-text.js";
import { architectureLimits } from "./limits.js";
import { conversation, questionFields } from "./question.js";
import { isIdOfDecision } from "./questions-read.js";
import { recordStretches } from "./record-stretches.js";
import type { SaveRun } from "./save-runs.js";

/** So many records are counted, and then it is said that there are more. */
export const mostCounted = 1000;
/** A longer record is not sent for its line. */
export const longestSent = 64 * 1024;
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
type Line = Omit<RecordChange, "is" | "id" | "at" | "by">;
interface Told {
  line: Line;
  mentions: string[];
}
/** One save's change of a record, under the ID it had. */
interface Step extends Told {
  id: string;
  checkpoint: string;
  first: number;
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
    changedAfter = db.prepare(
      `SELECT 1 FROM plan_record_history WHERE id = ? AND seq > ${end} LIMIT 1`,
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
  const read = (id: string) => {
    const n = Number(times.get(id)!.n);
    if (!n || isToldByQuestion(id)) return undefined;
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
  /** What it was called at the end of the time. The plan of today says it only
   * of one that did not change since. */
  const titleThen = (id: string) => {
    const said =
      parsed(lastKept(id))?.title ??
      (changedAfter.get(id) ? undefined : record.get(id)?.title);
    return typeof said === "string" ? said : undefined;
  };
  const titleLast = (id: string) => titleThen(id) ?? id;
  const stretches = recordStretches(db, stateAt),
    /** The saves of the time that changed what is of a stretch. */
    changesIn = `FROM plan_record_history AS h WHERE h.id = ? AND h.seq > max(?, ${start}) AND h.seq <= ? AND ${isChange("h")}`,
    timesIn = db.prepare(
      `SELECT count(DISTINCT h.checkpoint) AS n, min(h.seq) AS first, max(h.seq) AS last ${changesIn}`,
    ),
    runsIn = db.prepare(
      `SELECT h.checkpoint, min(h.seq) AS first, max(h.seq) AS last ${changesIn} GROUP BY h.checkpoint ORDER BY last DESC LIMIT ?`,
    ),
    saveAt = db.prepare(
      "SELECT checkpoint FROM plan_record_history WHERE seq = ?",
    );
  return {
    titleLast,
    title: (id: string) => titleThen(id.replace(/^plan:/, "")),
    /** The records whose last change is in a save, the last one first. */
    lastIn: (run: SaveRun, limit: number, before = newestSeq) =>
      take(lastOf(run, before), limit),
    /** The first of the time, the last changed one first. */
    first: (limit: number) =>
      take(lastOf({ begin: start + 1, end }, newestSeq), limit).map(
        ({ id }) => ({ id, title: titleLast(id) }),
      ),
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
      return found && tell(id, found);
    },
    /** What the time did to one record, whatever its ID was: with the first and
     * the last save of it, and the ID it had before. */
    whole(id: string) {
      const all = stretches.of(id, end),
        told = all
          .map(({ id, after, upTo }) => timesIn.get(id, after, upTo)!)
          .filter(({ n }) => n);
      if (!told.length) return undefined;
      const then = all.find(({ after }) => after < start),
        oldest = all.at(-1)!,
        hadId = then ? (then === all[0] ? undefined : then.id) : oldest.hadId;
      let was = then && stateAt(then.id, start);
      const first = Number(told.at(-1)!.first);
      if (was === undefined && changeAt.get(first)?.change === "added")
        was = null;
      const now = stateAt(id, end) ?? null,
        times = told.reduce((sum, { n }) => sum + Number(n), 0);
      return {
        ...(isToldByQuestion(id)
          ? {}
          : {
              told: tell(
                id,
                { was, now, times, change: kindOf(was, now) },
                hadId,
              ),
            }),
        first: String(saveAt.get(first)!.checkpoint),
        last: String(saveAt.get(told[0]!.last!)!.checkpoint),
        idBefore: then?.id ?? id,
      };
    },
    /** Each save that changed it, the newest first, under the ID it had. */
    steps(id: string, before: number, limit: number) {
      const found: Step[] = [],
        all = stretches.of(id, end);
      for (const [i, { id, after, upTo, hadId }] of all.entries()) {
        const older = all[i + 1];
        const runs = runsIn.all(
          ...[id, after, Math.min(upTo, before - 1), limit - found.length],
        ) as unknown as { checkpoint: string; first: number; last: number }[];
        for (const { checkpoint, first, last } of runs) {
          const begins = first === after + 1,
            kept =
              begins && older
                ? stateAt(older.id, older.upTo)
                : stateAt(id, first - 1),
            isNew =
              !kept && (begins || changeAt.get(first)?.change === "added"),
            was = isNew ? null : kept,
            now = stateAt(id, last) ?? null,
            change = now === null ? "gone" : was === null ? "new" : "changed";
          found.push({
            ...{ id, checkpoint, first },
            ...tell(
              id,
              { was, now, times: 1, change },
              begins ? hadId : undefined,
              stretches.saveOf(last, checkpoint),
            ),
          });
        }
        if (found.length >= limit) break;
      }
      return found;
    },
    /** The ID it has by now. */
    idNow: (id: string) => stretches.idAt(id, end),
    counts,
  };

  /** What a record is part of and connected with, by the IDs those records have
   * at the end of the time: the one it was written with can be of another
   * record since. */
  function speaking(item: Item | undefined, seq: number): Item | undefined {
    if (!item || seq >= end) return item;
    const of = (target: unknown) =>
      typeof target === "string" && target.startsWith("plan:")
        ? `plan:${stretches.idAt(target.slice(5), seq, end)}`
        : target;
    return {
      ...item,
      ...("parent" in item ? { parent: of(item.parent) } : {}),
      ...(Array.isArray(item.links)
        ? {
            links: item.links.map((link: unknown) =>
              object(link) ? { ...link, target: of(link.target) } : link,
            ),
          }
        : {}),
    };
  }
  /** The record's line, and what else it speaks of. */
  function tell(
    id: string,
    { was, now, times, change }: Found,
    hadId?: string,
    at = { before: start, end },
  ): Told {
    const before = speaking(parsed(was), at.before),
      after = speaking(parsed(now), at.end),
      isLong = (was?.length ?? 0) + (now?.length ?? 0) > longestSent;
    const line = {
      title: titleLast(id),
      change,
      times,
      ...(isLong ? {} : { was: before, now: after }),
      ...answerIn(before, after),
      ...(hadId === undefined ? {} : { hadId }),
    };
    return { line, mentions: isLong ? [] : mentions(before, after) };
  }
  /** Each record of the time once. */
  function counts() {
    const counts = noCounts();
    let n = 0;
    for (const row of db
      .prepare(
        `SELECT DISTINCT h.id FROM plan_record_history AS h WHERE h.seq > ${start} AND h.seq <= ${end} AND ${isChange("h")}`,
      )
      .iterate()) {
      const found = read(String(row.id));
      if (!found) continue;
      if (++n > mostCounted) {
        counts.isMore = true;
        break;
      }
      counts[found.change]++;
    }
    return counts;
  }
  function* lastOf(run: Pick<SaveRun, "begin" | "end">, before: number) {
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
export const mentions = (...items: (Item | undefined)[]): string[] =>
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
