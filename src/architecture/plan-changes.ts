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
  Saved,
} from "../shared/plan-changes.js";
import { importedSaves } from "./imported-saves.js";
import { keptFrom, savesFrom, toldTime } from "./plan-changes-known.js";
import {
  mostCounted,
  newestSeq,
  noCounts,
  recordsReader,
} from "./plan-changes-records.js";
import { agentNamed, savedBy } from "./recent-saves.js";
import { planLine, savedOn } from "./saved-on.js";
import { hasRecordHistory, saveRuns, type SaveRun } from "./save-runs.js";
import { saidToOthers } from "./plan-entity.js";
import { asOthersSee, keptItem } from "./record-then.js";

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
    all = changesReader(db, 1, upTo),
    ever = all?.steps(id, ask.before),
    idNow = version === undefined ? id : (all?.idNow(id) ?? id),
    inTime =
      ask.before === undefined
        ? changesReader(db, begins, upTo)?.ofRecord(id)
        : undefined;
  return {
    ...(ever ?? { steps: [] }),
    ...inTime,
    ...(idNow === id ? {} : { idNow }),
    names: { ...ever?.names, ...inTime?.names },
  };
}
const ordinalOf = (db: Database, save: string) => {
  const found = db
    .prepare("SELECT ordinal FROM checkpoint_log WHERE checkpoint = ?")
    .get(save);
  return found && Number(found.ordinal);
};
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
  return ({ ordinal, at, source }: Save): Saved => {
    if (imported(ordinal)) return { at, by: null };
    const agent = agentNamed(source);
    return { at, by: savedBy(source), ...(agent ? { agent } : {}) };
  };
}

/** So many changes of one record are looked through. */
const mostLooked = 30;
/** When a record was last another for those that rest on it, and by whom: not
 * when somebody only looked at it, gave it another status or connected it. None
 * where that is further back, or was not kept. */
export function lastReworded(db: Database): (id: string) => Saved | undefined {
  if (!hasRecordHistory(db)) return () => undefined;
  const changes = db.prepare(
      `SELECT h.document, h.body, ${saveColumns} FROM plan_record_history AS h JOIN checkpoints AS c ON c.id = h.checkpoint JOIN checkpoint_log AS l ON l.checkpoint = c.id WHERE h.id = ? ORDER BY h.seq DESC LIMIT ${mostLooked}`,
    ),
    saved = savedIn(db);
  return (id) => {
    let seen: string | undefined, by: Save | undefined;
    for (const row of changes.iterate(id)) {
      const save = asSave(row);
      if (row.body === null) {
        // Moved to another document it is written twice in one save. Else it
        // was gone, and is there again since.
        if (save.id === by?.id) continue;
        return by && saved(by);
      }
      const now = asOthersSee(
        String(row.document),
        saidToOthers(keptItem(row.body)),
      );
      if (seen !== undefined && now !== seen) return saved(by!);
      seen = now;
      by = save;
    }
    return undefined;
  };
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
      last.agent === now.agent &&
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
    saved = savedIn(db),
    names: Record<string, string> = {};
  const named = <T extends { mentions: string[] }>(told: T) => {
    for (const target of told.mentions)
      names[target] ??= records.title(target) ?? "";
    return told;
  };
  const lines = (save: Save, ids: { id: string }[]) =>
    ids.flatMap(({ id }): RecordChange[] => {
      const change = records.change(id);
      return change
        ? [{ is: "record", id, ...named(change).line, ...saved(save) }]
        : [];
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
      const whole = records.whole(id);
      if (!whole) return undefined;
      const { told, idBefore } = whole,
        { save: first, before } = savedAs(whole.first),
        change = told && {
          ...{ is: "record" as const, id, ...named(told).line },
          ...saved(savedAs(whole.last).save),
        };
      return {
        names,
        ...(change ? { change } : {}),
        // Others can have changed it since.
        ...(change?.change === "new" ? { made: saved(first) } : {}),
        ...(before !== undefined && change?.change !== "new"
          ? { before, ...(idBefore === id ? {} : { idBefore }) }
          : {}),
      };
    },
    /** Each change of one record. */
    steps(id: string, earlierThan = newestSeq): RecordHistory {
      const found = records.steps(id, earlierThan, pageSteps + 1),
        shown = found.slice(0, pageSteps);
      const steps = shown.map(
        ({ id, checkpoint, line, mentions }): RecordStep => {
          const { save, before } = savedAs(checkpoint);
          named({ mentions });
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
    idNow: (id: string) => records.idNow(id),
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
