// SPDX-License-Identifier: MIT
/** What changed in the plan since a time, a line for each record, read from the
 * end of its history a page at a time: nothing here reads a whole plan, and of
 * a save that changed many records only the first are named. */
import type { DatabaseSync as Database } from "node:sqlite";
import type {
  ManyChanges,
  OneSave,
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
import { planLine, savedOn } from "./saved-on.js";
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
/** Saves without a changed record that stand in one line. */
const otherSaves = 20;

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
  /** No lines: how many there are, and so many of the records by name. */
  first?: number | undefined;
}
export function planChanges(db: Database, ask: PlanChangesAsk): PlanChanges {
  const line = planLine(db),
    { first, begins, upTo, lost } = toldTime(db, line, ask.since, ask.upTo),
    reader = changesReader(db, begins, upTo),
    isFirstPage = ask.before === undefined && ask.save === undefined;
  return {
    ...(ask.first !== undefined
      ? { first: reader?.first(ask.first) ?? [], items: [], names: {} }
      : ask.save !== undefined
        ? (reader?.ofSave(ask.save, ask.after) ?? { items: [], names: {} })
        : page(ask.before ?? upTo + 1)),
    ...(isFirstPage && ask.since !== undefined
      ? { counts: reader?.counts() ?? noCounts() }
      : {}),
    ...(lost ? { notKept: { lost, ...keptFrom(db, line, lost, upTo) } } : {}),
    upTo,
  };

  /** After what is known the saves of which it is not known what they changed:
   * each of them can be seen all the same. */
  function page(before: number): Told {
    const known = reader?.page(before) ?? { items: [], names: {} };
    if (known.next !== undefined || (reader && begins <= first)) return known;
    const { items, next } = linesBefore(
      db,
      first,
      reader ? Math.min(before, begins) : before,
    );
    return {
      ...known,
      items: [...known.items, ...items],
      ...(next === undefined ? {} : { next }),
    };
  }
}
/** Every change of one record, a page at a time, and what a time did to it. */
export function recordHistoryOf(
  db: Database,
  id: string,
  ask: Pick<PlanChangesAsk, "since" | "before"> & {
    /** Only up to this version of the plan. */
    upToVersion?: string | undefined;
  },
): RecordHistory {
  const version = ask.upToVersion,
    line = planLine(db);
  // What happened on a branch was not kept here.
  if (version !== undefined && !line.has(version))
    return { steps: [], names: {}, isNotKnown: true };
  const { begins, upTo } = toldTime(
      db,
      line,
      ask.since,
      version === undefined ? undefined : ordinalOf(db, version),
    ),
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
const ordinalOf = (db: Database, save: string) => {
  const found = db
    .prepare("SELECT ordinal FROM checkpoint_log WHERE checkpoint = ?")
    .get(save);
  return found && Number(found.ordinal);
};
/** What taking the plan back to a save would do; none where that is not one
 * of its saves. */
export function takenBack(db: Database, save: string): TakenBack | undefined {
  // Read first: where another is saved meanwhile, that one is refused.
  const active = String(
      db.prepare("SELECT value FROM meta WHERE key = 'active'").get()?.value,
    ),
    ordinal = ordinalOf(db, save),
    line = planLine(db);
  if (ordinal === undefined) return undefined;
  // What was saved after a version the plan did not come from is no way back
  // to it: nothing is known then of what would be different.
  const upTo = lastSave(db);
  if (!line.has(save)) return { ...nothingBack(), active, isPartly: true };
  const begins = ordinal + 1,
    isPartly = begins <= upTo && lastUnknown(db, line, begins, upTo) >= begins;
  return {
    ...(changesReader(db, begins, upTo)?.takenBack() ?? nothingBack()),
    active,
    ...(isPartly ? { isPartly } : {}),
  };
}
const nothingBack = () => ({
  counts: noCounts(),
  others: 0,
  first: [],
  inUse: [],
});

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
/** When a save was made and by whom, where that was here. */
function savedIn(db: Database) {
  const imported = importedSaves(db);
  return ({ ordinal, at, source }: Save) => ({
    at,
    by: imported(ordinal) ? null : savedBy(source),
  });
}

/** A page of lines, from the save before `before` back to `firstSave`:
 * `changesOf` gives those of a save that changed records. The others stand in
 * one line where they are beside each other, as long as it is no long list. */
function linesBefore(
  db: Database,
  firstSave: number,
  before: number,
  changesOf: (save: Save) => PlanChange[] | undefined = () => undefined,
): Pick<PlanChanges, "items" | "next"> {
  const items: PlanChange[] = [],
    saved = savedIn(db),
    versionBefore = savedOn(db);
  let seen = 0;
  for (const row of db
    .prepare(
      `SELECT ${saveColumns} ${savesFrom} WHERE l.ordinal < ? AND l.ordinal >= ? ORDER BY l.ordinal DESC`,
    )
    .iterate(before, firstSave)) {
    const save = asSave(row),
      changes = changesOf(save);
    if (changes) items.push(...changes);
    else addOther(save);
    if (items.length >= pageLines || ++seen >= pageSaves)
      return { items, next: save.ordinal };
  }
  return { items };

  function addOther(save: Save) {
    const last = items.at(-1),
      now = saved(save),
      earlier = versionBefore(save.id);
    const one: OneSave = {
      ...{ label: save.label, at: save.at, revision: save.id },
      ...(earlier === undefined ? {} : { before: earlier }),
    };
    if (
      last?.is === "other" &&
      last.by === now.by &&
      last.saves.length < otherSaves
    )
      last.saves.push(one);
    else items.push({ is: "other", save: save.ordinal, saves: [one], ...now });
  }
}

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
    saved = savedIn(db),
    names: Record<string, string> = {};
  const lines = (save: Save, ids: { id: string }[], isAlone = false) =>
    ids.flatMap(({ id }): RecordChange[] => {
      const change = isAlone ? records.changeAlone(id) : records.change(id);
      if (!change) return [];
      for (const target of change.mentions)
        names[target] ??= records.title(target) ?? "";
      return [{ is: "record", id, ...change.line, ...saved(save) }];
    });
  const saveOf = db.prepare(
      `SELECT ${saveColumns} ${savesFrom} WHERE c.id = ?`,
    ),
    versionBefore = savedOn(db);
  /** A save, and the version of the plan that it changed. */
  const savedAs = (checkpoint: string) => ({
    save: asSave(saveOf.get(checkpoint)!),
    before: versionBefore(checkpoint),
  });
  return {
    first: (limit: number) => records.first(limit),
    page(before: number): Told {
      let run = runAt(numberBefore(before));
      const page = linesBefore(db, firstSave, before, (save) => {
        if (run?.save !== save.id) return undefined;
        const own = run,
          last = records.lastIn(own, eachNamed + 1);
        run = runAt(own.begin - 1);
        // What it changed was changed again later: that is told at its records.
        // Where nothing of it was a change, it is a save like the others.
        if (!last.length && !records.isChangedIn(own)) return undefined;
        return last.length > eachNamed
          ? [many(save, own, last.slice(0, eachNamed))]
          : lines(save, last);
      });
      return { ...page, names };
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
      const [change] = lines(savedAs(ends.last).save, [{ id }], true),
        { save: first, before } = savedAs(ends.first);
      return {
        names,
        ...(change ? { change } : {}),
        // Others can have changed it since.
        ...(change?.change === "new" ? { made: saved(first) } : {}),
        ...(before !== undefined && change?.change !== "new" ? { before } : {}),
      };
    },
    /** Each change of one record. */
    steps(id: string, earlierThan = newestSeq): RecordHistory {
      const found = records.steps(id, earlierThan, pageSteps + 1),
        shown = found.slice(0, pageSteps);
      const steps = shown.map(
        ({ id, checkpoint, line, mentions }): RecordStep => {
          const { save, before } = savedAs(checkpoint);
          for (const target of mentions)
            names[target] ??= records.title(target) ?? "";
          return {
            ...{ is: "record", id, ...line, ...saved(save) },
            revision: checkpoint,
            ...(before !== undefined && line.change !== "new"
              ? { before }
              : {}),
          };
        },
      );
      return {
        steps,
        names,
        ...(found.length > pageSteps ? { next: shown.at(-1)!.first } : {}),
      };
    },
    takenBack(): Omit<TakenBack, "active"> {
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
      first: last
        .slice(0, 3)
        .map(({ id }) => ({ id, title: records.titleLast(id) })),
      ...saved(save),
    };
  }
}
