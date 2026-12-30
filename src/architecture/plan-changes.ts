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
import { importedSaves } from "./imported-saves.js";
import { architectureLimits } from "./limits.js";
import { conversation, questionFields } from "./question.js";
import { savedBy } from "./recent-saves.js";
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
  /** The records of this one save, from the line after `after`. */
  save?: number | undefined;
  after?: number | undefined;
}
const noCounts = (): ChangeCounts => ({
  ...{ new: 0, changed: 0, back: 0, gone: 0, passed: 0 },
  isMore: false,
});

export function planChanges(db: Database, ask: PlanChangesAsk): PlanChanges {
  const reader = hasRecordHistory(db) && changesReader(db, ask.since);
  if (!reader)
    return {
      items: [],
      names: {},
      ...(ask.since === undefined ? {} : { counts: noCounts() }),
    };
  if (ask.save !== undefined) return reader.ofSave(ask.save, ask.after);
  const page = reader.page(ask.before ?? newestSeq);
  return ask.before === undefined ? { ...page, ...reader.whole() } : page;
}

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

function changesReader(db: Database, since: string | undefined) {
  const first =
    since === undefined
      ? 0
      : db
          .prepare(
            `SELECT min(l.ordinal) AS n ${savesFrom} WHERE c.created >= ?`,
          )
          .get(since)!.n;
  if (first === null) return undefined;
  const firstSave = Number(first),
    { runAt, before: numberBefore } = saveRuns(db);
  const start = numberBefore(firstSave),
    records = recordsReader(db, start),
    imported = importedSaves(db),
    names: Record<string, string> = {};
  const saved = ({ ordinal, at, source }: Save) => ({
    at,
    by: imported(ordinal) ? null : savedBy(source),
  });
  const lines = (save: Save, seqs: { id: string; seq: number }[]) =>
    seqs.flatMap(({ id }): RecordChange[] => {
      const change = records.change(id);
      if (!change) return [];
      for (const target of change.mentions)
        names[target] ??= records.title(target) ?? "";
      return [{ is: "record", id, ...change.line, ...saved(save) }];
    });
  return {
    page(before: number): PlanChanges {
      const items: PlanChange[] = [];
      let run = runAt(before === newestSeq ? newestSeq : numberBefore(before)),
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
    ofSave(ordinal: number, after = newestSeq): PlanChanges {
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
    /** Of the time as a whole. */
    whole(): Pick<PlanChanges, "counts" | "keptFrom"> {
      const keptFrom = records.keptFrom(firstSave);
      return {
        ...(since === undefined ? {} : { counts: records.counts() }),
        ...(keptFrom === undefined ? {} : { keptFrom }),
      };
    },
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
 * it, and now. */
function recordsReader(db: Database, start: number) {
  const latest = "ORDER BY seq DESC LIMIT 2",
    kept = "SELECT checkpoint, change, body FROM plan_record_history";
  const upTo = db.prepare(`${kept} WHERE id = ? AND seq <= ? ${latest}`),
    begin = db.prepare(`${kept} WHERE id = ? AND seq > ? ORDER BY seq LIMIT 2`),
    since = db.prepare(
      "SELECT count(DISTINCT checkpoint) AS n FROM plan_record_history WHERE id = ? AND seq > ?",
    ),
    between = db.prepare(
      "SELECT body FROM plan_record_history WHERE id = ? AND seq > ? ORDER BY seq",
    ),
    whole = db.prepare(
      "SELECT body FROM plan_record_history WHERE id = ? AND body IS NOT NULL ORDER BY seq DESC LIMIT 1",
    ),
    record = db.prepare(
      "SELECT title, kind FROM plan_records WHERE id = ? LIMIT 1",
    ),
    decided = db.prepare(
      "SELECT r.id FROM plan_record_links AS l JOIN plan_records AS r ON r.id = substr(l.target, 6) WHERE l.source = 'plan:' || ? AND l.kind = 'satisfies' AND r.kind = 'question'",
    ),
    alone = db.prepare(
      "SELECT 1 FROM plan_record_history WHERE id = ?1 AND seq > ?3 AND checkpoint NOT IN (SELECT checkpoint FROM plan_record_history WHERE id = ?2 AND seq > ?3) LIMIT 1",
    );
  // The last change of a record there is: none of it comes after.
  const lastIn =
    "FROM plan_record_history AS h WHERE h.seq BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM plan_record_history AS n WHERE n.id = h.id AND n.seq > h.seq)";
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
  const isNewIn = (id: string) => {
    const [first, second] = begin.all(id, start) as unknown as Kept[];
    return (
      first!.change === "added" &&
      !(second?.checkpoint === first!.checkpoint && second.change === "removed")
    );
  };
  /** A decision that an answer made or changed: its question says so. One that
   * somebody changed by itself as well is a change of its own. */
  const isToldByQuestion = (id: string) =>
    record.get(id)?.kind === "decision" &&
    decided
      .all(id)
      .some((question) => !alone.get(id, String(question.id), start));
  const read = (id: string) => {
    if (isToldByQuestion(id)) return {};
    let was = stateAt(id, start);
    if (was === undefined && isNewIn(id)) was = null;
    const now = stateAt(id, newestSeq) ?? null;
    return { was, now, change: kindOf(id, was, now) };
  };
  /** None where the record was only moved from one document to another. */
  function kindOf(
    id: string,
    was: string | null | undefined,
    now: string | null,
  ): ChangeKind | undefined {
    if (now === null) return was === null ? "passed" : "gone";
    if (was === null) return "new";
    if (was !== now) return "changed";
    for (const { body } of between.iterate(id, start))
      if (body !== null && text(body) !== was) return "back";
    return undefined;
  }
  const titleOf = (id: string) => {
    const now = record.get(id)?.title;
    return typeof now === "string" ? now : undefined;
  };
  return {
    title: (id: string) => titleOf(id.replace(/^plan:/, "")),
    lastIn: (run: SaveRun, limit: number, before = newestSeq) =>
      db
        .prepare(
          `SELECT h.id, h.seq ${lastIn} AND h.seq < ? ORDER BY h.seq DESC LIMIT ?`,
        )
        .all(Math.max(run.begin, start + 1), run.end, before, limit)
        .map((row) => ({ id: String(row.id), seq: Number(row.seq) })),
    countIn: (run: SaveRun) =>
      Number(
        db
          .prepare(`SELECT count(*) AS n FROM (SELECT 1 ${lastIn} LIMIT ?)`)
          .get(Math.max(run.begin, start + 1), run.end, mostCounted + 1)!.n,
      ),
    change(id: string) {
      const { was, now, change } = read(id);
      if (!change) return undefined;
      const [before, after] = [was, now].map(parsed),
        said = after ?? before ?? parsed(lastKept(id)),
        isLong = (was?.length ?? 0) + (now?.length ?? 0) > longestSent;
      const answer = answerIn(before, after);
      const line = {
        title:
          titleOf(id) ??
          (typeof said?.title === "string" ? said.title : undefined) ??
          id,
        change,
        times: Number(since.get(id, start)!.n),
        ...(isLong ? {} : { was: before, now: after }),
        ...(answer ? { answer } : {}),
      };
      return { line, mentions: isLong ? [] : mentions(before, after) };
    },
    counts(): ChangeCounts {
      const counts = noCounts();
      let n = 0;
      for (const { id } of db
        .prepare(
          "SELECT DISTINCT id FROM plan_record_history WHERE seq > ? LIMIT ?",
        )
        .iterate(start, mostCounted + 1)) {
        if (++n > mostCounted) counts.isMore = true;
        else {
          const { change } = read(String(id));
          if (change) counts[change]++;
        }
      }
      return counts;
    },
    /** A plan from before changes were kept, or whose oldest were taken out,
     * has records of which nothing is known. */
    keptFrom(firstSave: number): string | undefined {
      const first = db
        .prepare(
          `SELECT l.ordinal, c.created ${savesFrom} WHERE c.id = (SELECT checkpoint FROM plan_record_history ORDER BY seq LIMIT 1)`,
        )
        .get();
      const isWithin = !!first && Number(first.ordinal) > firstSave;
      return isWithin &&
        db
          .prepare(
            "SELECT 1 FROM plan_records AS r WHERE NOT EXISTS (SELECT 1 FROM plan_record_history AS h WHERE h.id = r.id AND h.change = 'added') LIMIT 1",
          )
          .get()
        ? String(first.created)
        : undefined;
    },
  };
}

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
/** What a question was given for an answer in between. */
function answerIn(before: Item | undefined, after: Item | undefined) {
  if (after?.kind !== "question") return undefined;
  const { asked, answers, isOther } = questionFields(after);
  if (isOther || answers.length <= questionFields(before ?? {}).answers.length)
    return undefined;
  const settled = conversation(asked, answers).settled;
  return settled?.isDecision
    ? { title: settled.title, by: answers[settled.turn - 1]?.by.name ?? "" }
    : undefined;
}
