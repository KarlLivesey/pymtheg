// SPDX-License-Identifier: MIT
/** What changed in the plan since a time, a line for each record, read from the
 * end of its history a page at a time: nothing here reads a whole plan, and of
 * a save that changed many records only the first are named. */
import type { DatabaseSync as Database } from "node:sqlite";
import type {
  ChangeCounts,
  ChangeKind,
  ManyChanges,
  OtherSaves,
  PlanChange,
  PlanChanges,
  RecordChange,
} from "../shared/plan-changes.js";
import { object } from "../shared/guards.js";
import { unpackText } from "../storage/packed-text.js";
import { importedRanges, importedSaves, lastSave } from "./imported-saves.js";
import { architectureLimits } from "./limits.js";
import { conversation, questionFields } from "./question.js";
import { savedBy } from "./recent-saves.js";
import { isIdOfDecision } from "./questions-read.js";
import { hasRecordHistory, saveRuns, type SaveRun } from "./save-runs.js";

/** Of a save that changed more records than this, they are one line. */
const eachNamed = 8;
/** A page has some more where its last save has several. */
const pageLines = 40;
/** Saves looked at for one page: those whose records all changed again later
 * have no line. */
const pageSaves = 2000;
/** So many records are counted, and then it is said that there are more. */
const mostCounted = 1000;
/** A longer record is not sent for its line. */
const longestSent = 64 * 1024;
const namedOther = 3;
const newestSeq = Number.MAX_SAFE_INTEGER;

export interface PlanChangesAsk {
  /** Since when (ISO); from the beginning without it. */
  since?: string | undefined;
  /** Only what was saved before this one: the next page. */
  before?: number | undefined;
  /** The newest save that the first page told of. */
  upTo?: number | undefined;
  /** The records of this one save, from the line after `after`. */
  save?: number | undefined;
  after?: number | undefined;
}
const noCounts = (): ChangeCounts => ({
  ...{ new: 0, changed: 0, back: 0, gone: 0, passed: 0 },
  isMore: false,
});

export function planChanges(db: Database, ask: PlanChangesAsk): PlanChanges {
  const upTo = Math.min(ask.upTo ?? newestSeq, lastSave(db)),
    first = firstSaveOf(db, ask.since, upTo),
    lost = lastUnknown(db, first, upTo);
  const isFirstPage = ask.before === undefined && ask.save === undefined;
  const begins = Math.max(first ?? upTo + 1, lost + 1);
  const reader =
    begins <= upTo && hasRecordHistory(db)
      ? changesReader(db, begins, upTo)
      : undefined;
  const counted = isFirstPage && ask.since !== undefined;
  return {
    ...(!reader
      ? { items: [], names: {} }
      : ask.save !== undefined
        ? reader.ofSave(ask.save, ask.after)
        : reader.page(ask.before ?? upTo + 1)),
    ...(counted ? { counts: reader?.counts() ?? noCounts() } : {}),
    ...(isFirstPage && lost ? { notKept: keptFrom(db, lost, upTo) } : {}),
    upTo,
  };
}

/** The first save since a time; none where nothing was saved since. */
function firstSaveOf(db: Database, since: string | undefined, upTo: number) {
  if (since === undefined) return 1;
  const { n } = db
    .prepare(
      `SELECT min(l.ordinal) AS n ${savesFrom} WHERE c.created >= ? AND l.ordinal <= ?`,
    )
    .get(since, upTo)!;
  return n === null ? undefined : Number(n);
}

/** The last save of the time of which it is not known what it changed; 0 where
 * all is known. What is taken out leaves a gap in the numbers of the log. What
 * an import brought says nothing of records, and not when it came: only a save
 * of one's own after it does. */
function lastUnknown(db: Database, first: number | undefined, upTo: number) {
  const before = Number(
    first === undefined
      ? upTo
      : (db
          .prepare(
            "SELECT max(ordinal) AS n FROM checkpoint_log WHERE ordinal < ?",
          )
          .get(first)!.n ?? 0),
  );
  const gap = db
    .prepare(
      "SELECT max(l.ordinal) - 1 AS n FROM checkpoint_log AS l WHERE l.ordinal > ?1 + 1 AND l.ordinal <= ?2 AND NOT EXISTS (SELECT 1 FROM checkpoint_log AS b WHERE b.ordinal = l.ordinal - 1)",
    )
    .get(before, upTo)!.n;
  const came = importedRanges(db).findLast(
    ([, to]) => to >= Math.max(1, before),
  );
  return Math.max(
    Number(gap ?? 0),
    Math.min(came?.[1] ?? 0, upTo),
    first === undefined ? 0 : lastUnrecorded(db, first, upTo),
  );
}
/** A plan from before its changes were kept has records whose beginning is not
 * known, and saves without a word of what they changed. */
function lastUnrecorded(db: Database, first: number, upTo: number): number {
  const isThere = hasRecordHistory(db),
    begun = isThere
      ? db
          .prepare(
            "SELECT ordinal AS n FROM checkpoint_log WHERE checkpoint = (SELECT checkpoint FROM plan_record_history ORDER BY seq LIMIT 1)",
          )
          .get()?.n
      : undefined,
    last = begun === undefined ? upTo : Math.min(Number(begun) - 1, upTo);
  if (last < first || !hasPlanRecords(db)) return 0;
  const isUnknown = db
    .prepare(
      `SELECT 1 FROM plan_records AS r${isThere ? " WHERE NOT EXISTS (SELECT 1 FROM plan_record_history AS h WHERE h.id = r.id AND h.change = 'added')" : ""} LIMIT 1`,
    )
    .get();
  return isUnknown ? last : 0;
}
const hasPlanRecords = (db: Database) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_records'").get();
function keptFrom(db: Database, lost: number, upTo: number) {
  const { at } = db
    .prepare(
      `SELECT c.created AS at ${savesFrom} WHERE l.ordinal > ? AND l.ordinal <= ? ORDER BY l.ordinal LIMIT 1`,
    )
    .get(lost, upTo) ?? { at: undefined };
  return typeof at === "string" ? { keptFrom: at } : {};
}

/** A page, before what is true of all of them. */
type Told = Pick<PlanChanges, "items" | "names" | "next">;

interface Save {
  ordinal: number;
  id: string;
  label: string;
  at: string;
  source: string;
}
const asSave = (row: Record<string, unknown>): Save => ({
  ordinal: Number(row.ordinal),
  id: String(row.id),
  label: String(row.label),
  at: String(row.created),
  source: String(row.source),
});
const saveColumns = "l.ordinal, c.id, c.label, c.source, c.created";
const savesFrom =
  "FROM checkpoint_log AS l JOIN checkpoints AS c ON c.id = l.checkpoint";

/** The saves from `firstSave` to `upTo`, both by their numbers in the log. */
function changesReader(db: Database, firstSave: number, upTo: number) {
  const { runAt, before: numberBefore } = saveRuns(db);
  const records = recordsReader(
      db,
      numberBefore(firstSave),
      numberBefore(upTo + 1),
    ),
    imported = importedSaves(db),
    names: Record<string, string> = {};
  const saved = ({ ordinal, at, source }: Save) => ({
    at,
    by: imported(ordinal) ? null : savedBy(source),
  });
  const lines = (save: Save, ids: { id: string }[]) =>
    ids.flatMap(({ id }): RecordChange[] => {
      const change = records.change(id);
      if (!change) return [];
      for (const target of change.mentions)
        names[target] ??= records.title(target) ?? "";
      return [{ is: "record", id, ...change.line, ...saved(save) }];
    });
  return {
    page(before: number): Told {
      const items: PlanChange[] = [];
      let run = runAt(numberBefore(before)),
        seen = 0,
        next: number | undefined;
      for (const row of db
        .prepare(
          `SELECT ${saveColumns} ${savesFrom} WHERE l.ordinal < ? AND l.ordinal >= ? ORDER BY l.ordinal DESC`,
        )
        .iterate(before, firstSave)) {
        const save = asSave(row);
        if (run?.save === save.id) {
          const last = records.lastIn(run, eachNamed + 1);
          if (last.length > eachNamed)
            items.push(many(save, run, last.slice(0, eachNamed)));
          else items.push(...lines(save, last));
          run = runAt(run.begin - 1);
        } else addOther(items, save);
        if (items.length >= pageLines || ++seen >= pageSaves) {
          next = save.ordinal;
          break;
        }
      }
      return { items, names, ...(next === undefined ? {} : { next }) };
    },
    ofSave(ordinal: number, after = newestSeq): Told {
      const row = db
          .prepare(`SELECT ${saveColumns} ${savesFrom} WHERE l.ordinal = ?`)
          .get(ordinal),
        run = runAt(numberBefore(ordinal + 1));
      if (!row || !run || run.save !== row.id) return { items: [], names };
      const last = records.lastIn(run, pageLines + 1, after),
        shown = last.slice(0, pageLines);
      return {
        items: lines(asSave(row), shown),
        names,
        ...(last.length > pageLines ? { next: shown.at(-1)!.seq } : {}),
      };
    },
    counts: () => records.counts(),
  };

  function many(save: Save, run: SaveRun, last: { id: string }[]): ManyChanges {
    const count = records.countIn(run);
    return {
      is: "many",
      save: save.ordinal,
      count: Math.min(count, mostCounted),
      isMore: count > mostCounted,
      titles: last.slice(0, 3).map(({ id }) => records.title(id) ?? id),
      ...saved(save),
    };
  }
  /** Beside each other they are one line: the newest is said. */
  function addOther(items: PlanChange[], save: Save) {
    const last = items.at(-1),
      now = saved(save);
    if (last?.is === "other" && last.by === now.by) {
      last.count++;
      if (last.labels.length < namedOther && !last.labels.includes(save.label))
        last.labels.push(save.label);
      return;
    }
    const other: OtherSaves = {
      is: "other",
      save: save.ordinal,
      count: 1,
      labels: [save.label],
      ...now,
    };
    items.push(other);
  }
}

interface Kept {
  checkpoint: string;
  change: string;
  body: unknown;
}
/** What is kept of each record: before the time that begins after `start`, in
 * it, and at its `end`. What a change is, is said once (`isChange`): the lines,
 * those of many at once and the counts all go by it. */
function recordsReader(db: Database, start: number, end: number) {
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
  const titleOf = (id: string) => {
    const now = record.get(id)?.title;
    return typeof now === "string" ? now : undefined;
  };
  return {
    title: (id: string) => titleOf(id.replace(/^plan:/, "")),
    /** The records whose last change is in a save, the last one first. */
    lastIn: (run: SaveRun, limit: number, before = newestSeq) =>
      take(lastOf(run, before), limit),
    countIn: (run: SaveRun) =>
      take(lastOf(run, newestSeq), mostCounted + 1).length,
    change(id: string) {
      const found = read(id);
      if (!found) return undefined;
      const { was, now, times: n, change } = found;
      const [before, after] = [was, now].map(parsed),
        said = after ?? before ?? parsed(lastKept(id)),
        isLong = (was?.length ?? 0) + (now?.length ?? 0) > longestSent;
      const line = {
        title:
          titleOf(id) ??
          (typeof said?.title === "string" ? said.title : undefined) ??
          id,
        change,
        times: n,
        ...(isLong ? {} : { was: before, now: after }),
        ...answerIn(before, after),
      };
      return { line, mentions: isLong ? [] : mentions(before, after) };
    },
    counts(): ChangeCounts {
      const counts = noCounts();
      let n = 0;
      for (const { id } of db
        .prepare(
          `SELECT DISTINCT h.id FROM plan_record_history AS h WHERE h.seq > ${start} AND h.seq <= ${end} AND ${isChange("h")}`,
        )
        .iterate()) {
        const found = read(String(id));
        if (!found) continue;
        if (++n > mostCounted) {
          counts.isMore = true;
          break;
        }
        counts[found.change]++;
      }
      return counts;
    },
  };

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
