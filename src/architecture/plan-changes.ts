// SPDX-License-Identifier: MIT
/** What changed in the plan since a time, a line for each record, read from the
 * end of its history a page at a time: nothing here reads a whole plan, and of
 * a save that changed many records only the first are named. */
import type { DatabaseSync as Database } from "node:sqlite";
import type {
  ManyChanges,
  OtherSaves,
  PlanChange,
  PlanChanges,
  RecordChange,
  RecordHistory,
  RecordStep,
  TakenBack,
} from "../shared/plan-changes.js";
import { importedSaves, lastSave } from "./imported-saves.js";
import {
  keptFrom,
  lastUnknown,
  savesFrom,
  toldTime,
} from "./plan-changes-known.js";
import {
  mostCounted,
  newestSeq,
  noCounts,
  recordsReader,
} from "./plan-changes-records.js";
import { usesOf } from "./planning-integrity.js";
import { personInStudio, savedBy } from "./recent-saves.js";
import { hasRecordHistory, saveRuns, type SaveRun } from "./save-runs.js";

/** Changes of one record on a page. */
const pageSteps = 20;
/** Of a save that changed more records than this, they are one line. */
const eachNamed = 8;
/** A page has some more where its last save has several. */
const pageLines = 40;
/** Saves looked at for one page: those whose records all changed again later
 * have no line. */
const pageSaves = 2000;
const namedOther = 3;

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
export function planChanges(db: Database, ask: PlanChangesAsk): PlanChanges {
  const { begins, upTo, lost } = toldTime(db, ask.since, ask.upTo),
    reader = changesReader(db, begins, upTo),
    isFirstPage = ask.before === undefined && ask.save === undefined;
  return {
    ...(!reader
      ? { items: [], names: {} }
      : ask.save !== undefined
        ? reader.ofSave(ask.save, ask.after)
        : reader.page(ask.before ?? upTo + 1)),
    ...(isFirstPage && ask.since !== undefined
      ? { counts: reader?.counts() ?? noCounts() }
      : {}),
    ...(lost ? { notKept: { lost, ...keptFrom(db, lost, upTo) } } : {}),
    upTo,
  };
}
/** Every change of one record, a page at a time, and what a time did to it. */
export function recordHistoryOf(
  db: Database,
  id: string,
  ask: Pick<PlanChangesAsk, "since" | "before">,
): RecordHistory {
  const { begins, upTo } = toldTime(db, ask.since),
    ever = changesReader(db, 1, upTo)?.steps(id, ask.before),
    inTime =
      ask.before === undefined
        ? changesReader(db, begins, upTo)?.ofRecord(id)
        : undefined;
  return {
    ...(ever ?? { steps: [] }),
    ...inTime,
    names: { ...ever?.names, ...inTime?.names },
  };
}
/** What taking the plan back to a save would do; none where that is not one
 * of its saves. */
export function takenBack(db: Database, save: string): TakenBack | undefined {
  const kept = db
    .prepare("SELECT ordinal FROM checkpoint_log WHERE checkpoint = ?")
    .get(save);
  if (!kept) return undefined;
  // What was saved after a version the plan did not come from is no way back
  // to it: nothing is known then of what would be different.
  const upTo = lastSave(db);
  if (!cameFrom(db, save)) return { ...nothingBack(), isPartly: true };
  const begins = Number(kept.ordinal) + 1,
    isPartly = begins <= upTo && lastUnknown(db, begins, upTo) >= begins;
  return {
    ...(changesReader(db, begins, upTo)?.takenBack() ?? nothingBack()),
    ...(isPartly ? { isPartly } : {}),
  };
}
const nothingBack = (): TakenBack => ({
  counts: noCounts(),
  others: 0,
  first: [],
  inUse: [],
});
/** Whether the current plan was saved on this version or on one after it. An
 * imported branch was not, and of old saves it was not recorded. */
const cameFrom = (db: Database, save: string) =>
  !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'checkpoint_parents'",
    )
    .get() &&
  !!db
    .prepare(
      `WITH RECURSIVE line(id) AS (
        SELECT value FROM meta WHERE key = 'active'
        UNION SELECT p.parent FROM line JOIN checkpoint_parents AS p ON p.checkpoint = line.id
        WHERE line.id <> ?1 AND p.parent IS NOT NULL
      ) SELECT 1 FROM line WHERE id = ?1`,
    )
    .get(save);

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

/** The saves from `firstSave` to `upTo`, both by their numbers in the log; none
 * where there are none, or no change of a record was ever kept. */
function changesReader(db: Database, firstSave: number, upTo: number) {
  if (firstSave > upTo || !hasRecordHistory(db)) return undefined;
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
  const saveOf = db.prepare(
      `SELECT ${saveColumns} ${savesFrom} WHERE c.id = ?`,
    ),
    saveBefore = db.prepare(
      "SELECT checkpoint FROM checkpoint_log WHERE ordinal < ? ORDER BY ordinal DESC LIMIT 1",
    );
  /** A save, and the version of the plan before it. */
  const savedAs = (checkpoint: string) => {
    const save = asSave(saveOf.get(checkpoint)!),
      before = saveBefore.get(save.ordinal)?.checkpoint;
    return { save, before: before === undefined ? undefined : String(before) };
  };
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
    /** What the time did to one record. */
    ofRecord(id: string): Omit<RecordHistory, "steps"> | undefined {
      const ends = records.ends(id);
      if (!ends) return undefined;
      const [change] = lines(savedAs(ends.last).save, [{ id }]),
        { before } = savedAs(ends.first);
      return {
        names,
        ...(change ? { change } : {}),
        ...(before !== undefined && change?.change !== "new" ? { before } : {}),
      };
    },
    /** Each change of one record. */
    steps(id: string, earlierThan = newestSeq): RecordHistory {
      const found = records.steps(id, earlierThan, pageSteps + 1),
        shown = found.slice(0, pageSteps);
      const steps = shown.map(({ checkpoint, line, mentions }): RecordStep => {
        const { save, before } = savedAs(checkpoint);
        for (const target of mentions)
          names[target] ??= records.title(target) ?? "";
        return {
          ...{ is: "record", id, ...line, ...saved(save) },
          revision: checkpoint,
          ...(before !== undefined && line.change !== "new" ? { before } : {}),
        };
      });
      return {
        steps,
        names,
        ...(found.length > pageSteps ? { next: shown.at(-1)!.first } : {}),
      };
    },
    takenBack(): TakenBack {
      const { added, ...found } = records.tally(
        (source, ordinal) => source !== personInStudio || imported(ordinal),
      );
      const inUse = usesOf(
        db,
        added.map((id) => `plan:${id}`),
      ).map(({ id }) => ({
        id: id.slice(5),
        title: records.titleLast(id.slice(5)),
      }));
      return { ...found, inUse };
    },
  };

  function many(save: Save, run: SaveRun, last: { id: string }[]): ManyChanges {
    const count = records.countIn(run);
    return {
      is: "many",
      save: save.ordinal,
      count: Math.min(count, mostCounted),
      isMore: count > mostCounted,
      titles: last.slice(0, 3).map(({ id }) => records.titleLast(id)),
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
