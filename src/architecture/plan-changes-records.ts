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
  /** It got its ID in this save: what was before stands under `hadId`, up to
   * here. */
  upTo?: number;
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
    changedAfter = db.prepare(
      `SELECT 1 FROM plan_record_history WHERE id = ? AND seq > ${end} LIMIT 1`,
    ),
    runOf = db.prepare(
      "SELECT min(seq) AS first, max(seq) AS last FROM plan_record_history WHERE id = ? AND checkpoint = ?",
    ),
    addedFrom = db.prepare(
      `SELECT checkpoint, min(seq) AS first, max(seq) AS last FROM plan_record_history WHERE id = ? AND change = 'added' AND seq >= ? AND seq < ? AND seq <= ${end} GROUP BY checkpoint ORDER BY last DESC`,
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
  /** What it was called at the end of the time. The plan of today says it only
   * of one that did not change since. */
  const titleThen = (id: string) => {
    const said =
      parsed(lastKept(id))?.title ??
      (changedAfter.get(id) ? undefined : record.get(id)?.title);
    return typeof said === "string" ? said : undefined;
  };
  const titleLast = (id: string) => titleThen(id) ?? id;
  /** The record that got this ID in a save, where the ID it had was given up in
   * the same one: what was kept under that is its own up to then. Else only
   * which ID it had, as far as it says so. */
  const beforeThisId = (
    checkpoint: string,
    now: string | null,
  ): { hadId: string; upTo?: number; was?: string } | undefined => {
    const had = parsed(now)?.previousIds;
    if (!Array.isArray(had) || !had.length) return undefined;
    const hadId = String(had.at(-1)),
      run = runOf.get(hadId, checkpoint)!;
    if (run.first === null) return { hadId };
    const was = stateAt(hadId, Number(run.first) - 1),
      isGone = stateAt(hadId, Number(run.last)) === null;
    return was && isGone ? { hadId, upTo: Number(run.first), was } : { hadId };
  };
  /** Under which ID a record is found before a change, and up to where: it can
   * have had several one after the other. */
  const idBefore = (id: string, before: number) => {
    let at = { id, upTo: newestSeq };
    for (let isOther = true; isOther; ) {
      isOther = false;
      for (const run of addedFrom.all(at.id, before, at.upTo)) {
        const first = Number(run.first);
        if (typeof stateAt(at.id, first - 1) === "string") continue;
        const { hadId, upTo } =
          beforeThisId(
            String(run.checkpoint),
            stateAt(at.id, Number(run.last)) ?? null,
          ) ?? {};
        if (!hadId || upTo === undefined) continue;
        at = { id: hadId, upTo };
        isOther = true;
        break;
      }
    }
    return { id: at.id, upTo: Math.min(before, at.upTo) };
  };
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
      return found && told(id, found);
    },
    /** The same of one looked at by itself, which got its ID in the time. */
    changeAlone(id: string) {
      const found = read(id),
        added =
          found?.change === "new"
            ? addedFrom.all(id, start + 1, newestSeq).at(-1)
            : undefined,
        had = added && beforeThisId(String(added.checkpoint), found!.now);
      if (!found || !had) return found && told(id, found);
      const { line, mentions } = told(id, {
        ...found,
        ...(had.was === undefined ? {} : { was: had.was, change: "changed" }),
      });
      return { line: { ...line, hadId: had.hadId }, mentions };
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
    /** Each save that changed it, the newest first; also those before it got
     * the ID it has. */
    steps(id: string, before: number, limit: number) {
      const found: Step[] = [];
      let at = idBefore(id, before);
      for (;;) {
        const own = stepsOf(at.id, at.upTo, limit - found.length);
        let older: typeof at | undefined;
        for (const step of own) {
          found.push(step);
          if (step.upTo === undefined) continue;
          older = { id: step.line.hadId!, upTo: step.upTo };
          break;
        }
        if (!older || found.length >= limit) return found;
        at = older;
      }
    },
    counts: () => tally().counts,
    tally,
  };

  /** Those under one ID. */
  function stepsOf(id: string, before: number, limit: number): Step[] {
    const runs = db
      .prepare(
        `SELECT h.checkpoint, min(h.seq) AS first, max(h.seq) AS last ${inTime} AND h.seq < ? GROUP BY h.checkpoint ORDER BY last DESC LIMIT ?`,
      )
      .all(id, before, limit) as unknown as {
      checkpoint: string;
      first: number;
      last: number;
    }[];
    return runs.map(({ checkpoint, first, last }) => {
      const kept = stateAt(id, first - 1),
        isAdded = kept === undefined && changeAt.get(first)?.change === "added",
        now = stateAt(id, last) ?? null,
        had =
          isAdded || kept === null ? beforeThisId(checkpoint, now) : undefined,
        was = had?.was ?? (isAdded ? null : kept),
        change = now === null ? "gone" : was === null ? "new" : "changed",
        { line, mentions } = told(id, { was, now, times: 1, change });
      return {
        ...{ id, checkpoint, first, mentions },
        line: { ...line, ...(had ? { hadId: had.hadId } : {}) },
        ...(had?.upTo === undefined ? {} : { upTo: had.upTo }),
      };
    });
  }
  /** The record's line, and what else it speaks of. */
  function told(id: string, { was, now, times, change }: Found): Told {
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
