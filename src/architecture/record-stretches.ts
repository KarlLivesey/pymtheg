// SPDX-License-Identifier: MIT
/** Which record it is, and what its ID was then: an ID can be given to a record
 * that had another one, and the one it gave up to a new record. */
import type { DatabaseSync as Database } from "node:sqlite";
import { object } from "../shared/guards.js";
import { saveRuns } from "./save-runs.js";

/** The changes kept under one ID that are of one record, by their numbers. */
export interface Stretch {
  id: string;
  /** Those after this number, up to the other one. */
  after: number;
  upTo: number;
  /** The ID it had until then, where it says so. The next stretch is of that,
   * but where it was not given up in the same save: then that is not known. */
  hadId?: string;
}
interface Run {
  checkpoint: string;
  first: number;
  last: number;
}
type StateAt = (id: string, seq: number) => string | null | undefined;

/** `stateAt` gives a record as a change left it: null where it was gone. */
export function recordStretches(db: Database, stateAt: StateAt) {
  const runs = "checkpoint, min(seq) AS first, max(seq) AS last",
    kept = "FROM plan_record_history WHERE",
    addedIn = db.prepare(
      `SELECT ${runs} ${kept} id = ? AND change = 'added' AND seq <= ? GROUP BY checkpoint ORDER BY last DESC`,
    ),
    runIn = db.prepare(`SELECT ${runs} ${kept} id = ? AND checkpoint = ?`),
    lastBefore = db.prepare(
      `SELECT ${runs} ${kept} id = ?1 AND checkpoint = (SELECT checkpoint ${kept} id = ?1 AND seq < ?2 ORDER BY seq DESC LIMIT 1)`,
    ),
    goneAfter = db.prepare(
      `SELECT ${runs} ${kept} id = ? AND change = 'removed' AND seq > ? GROUP BY checkpoint ORDER BY last LIMIT 1`,
    ),
    broughtIn = db.prepare(
      `SELECT DISTINCT id ${kept} seq BETWEEN ? AND ? AND change = 'added'`,
    ),
    nextSave = db.prepare(
      `SELECT seq ${kept} seq > ? AND checkpoint <> ? ORDER BY seq LIMIT 1`,
    ),
    { runAt } = saveRuns(db);
  const endOf = (seq: number, checkpoint: string) =>
    Number(nextSave.get(seq, checkpoint)?.seq ?? Number.MAX_SAFE_INTEGER) - 1;
  /** The record that got another ID in a save, and gave up this one. */
  const takenOnBy = (id: string, { checkpoint, last }: Run) =>
    broughtIn
      .all(runAt(last)!.begin, endOf(last, checkpoint))
      .map((row) => String(row.id))
      .find((other) => {
        const run = runIn.get(other, checkpoint) as unknown as Run;
        return hadBefore(stateAt(other, run.last)) === id;
      });
  /** Where an ID was given up in a save: the last number before that. */
  const givenUpIn = (id: string, checkpoint: string): number | undefined => {
    const { first, last } = runIn.get(id, checkpoint) as unknown as Run;
    return first !== null &&
      typeof stateAt(id, first - 1) === "string" &&
      stateAt(id, last) === null
      ? first - 1
      : undefined;
  };
  /** Which ID the record that had this one at a number has at another one. */
  const idAfter = (id: string, from: number, to: number): string => {
    let at = id,
      end = from;
    for (;;) {
      const run = goneAfter.get(at, end) as unknown as Run | undefined;
      if (!run || run.last > to) return at;
      // Where the plan was taken back it has one again that it had before.
      const again = idsBefore(stateAt(at, run.first - 1)).findLast((one) => {
        const own = runIn.get(one, run.checkpoint) as unknown as Run;
        return own.first !== null && typeof stateAt(one, own.last) === "string";
      });
      at = takenOnBy(at, run) ?? again ?? at;
      end = run.last;
    }
  };
  /** The stretch that ends at a number, and where the one before it does. */
  const endingAt = (
    id: string,
    upTo: number,
  ): { stretch: Stretch; older?: number } => {
    for (const { checkpoint, first, last } of addedIn.all(
      id,
      upTo,
    ) as unknown as Run[]) {
      const before = stateAt(id, first - 1),
        stretch = { id, after: first - 1, upTo };
      // Only written into another document.
      if (typeof before === "string") continue;
      const said = hadBefore(stateAt(id, last)),
        gone =
          before === null
            ? (lastBefore.get(id, first) as unknown as Run)
            : undefined,
        // Who took it on since, up to this save.
        begins = runAt(first)!.begin,
        other = gone && idAfter(id, gone.first - 1, begins - 1);
      for (const hadId of [said, other === id ? undefined : other]) {
        const older =
          hadId === undefined ? undefined : givenUpIn(hadId, checkpoint);
        if (older !== undefined)
          return { stretch: { ...stretch, hadId: hadId! }, older };
      }
      // One that was taken out and came back is the same one.
      if (other === id) continue;
      return { stretch: { ...stretch, ...(said ? { hadId: said } : {}) } };
    }
    return { stretch: { id, after: 0, upTo } };
  };
  return {
    /** All of a record that has this ID at a number, the newest first. */
    of(id: string, end: number): Stretch[] {
      const found: Stretch[] = [];
      let at: string | undefined = id,
        upTo = end;
      while (at !== undefined) {
        const { stretch, older } = endingAt(at, upTo);
        found.push(stretch);
        at = older === undefined ? undefined : stretch.hadId;
        upTo = older ?? 0;
      }
      return found;
    },
    /** The ID that a record has at another number, or by now, which had this
     * one at a number. */
    idAt: (id: string, from: number, to = Number.MAX_SAFE_INTEGER) =>
      idAfter(id, from, to),
    /** The numbers before and at the end of the save that a change is of. */
    saveOf: (seq: number, checkpoint: string) => ({
      before: runAt(seq)!.begin - 1,
      end: endOf(seq, checkpoint),
    }),
  };
}
/** The IDs it had, the last one last, where it says so. */
function idsBefore(body: string | null | undefined): string[] {
  if (!body?.includes('"previousIds"')) return [];
  const item: unknown = JSON.parse(body),
    had = object(item) ? item.previousIds : undefined;
  return Array.isArray(had) ? had.map(String) : [];
}
const hadBefore = (body: string | null | undefined) => idsBefore(body).at(-1);
