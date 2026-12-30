// SPDX-License-Identifier: MIT
/** Which record it is, and what its ID was then: an ID can be given to a record
 * that had another one, and the one it gave up to a new record. */
import type { DatabaseSync as Database } from "node:sqlite";
import { object } from "../shared/guards.js";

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
      `SELECT checkpoint ${kept} id = ? AND seq < ? ORDER BY seq DESC LIMIT 1`,
    ),
    goneAfter = db.prepare(
      `SELECT ${runs} ${kept} id = ? AND change = 'removed' AND seq > ? GROUP BY checkpoint ORDER BY last LIMIT 1`,
    ),
    addedWith = db.prepare(
      `SELECT DISTINCT id ${kept} checkpoint = ? AND change = 'added'`,
    );
  /** The record that got another ID in a save, and gave up this one. */
  const takenOnBy = (id: string, checkpoint: string) =>
    addedWith
      .all(checkpoint)
      .map((row) => String(row.id))
      .find((other) => {
        const { last } = runIn.get(other, checkpoint) as unknown as Run;
        return hadBefore(stateAt(other, last)) === id;
      });
  /** The stretch that ends at a number, and where the one before it does. */
  const endingAt = (
    id: string,
    upTo: number,
  ): { stretch: Stretch; older?: number } => {
    for (const run of addedIn.all(id, upTo) as unknown as Run[]) {
      const before = stateAt(id, run.first - 1),
        stretch = { id, after: run.first - 1, upTo };
      // Only written into another document.
      if (typeof before === "string") continue;
      const hadId = hadBefore(stateAt(id, run.last));
      if (hadId !== undefined) {
        const own = runIn.get(hadId, run.checkpoint) as unknown as Run,
          isGivenUp =
            typeof stateAt(hadId, own.first - 1) === "string" &&
            stateAt(hadId, own.last) === null;
        return {
          stretch: { ...stretch, hadId },
          ...(isGivenUp ? { older: own.first - 1 } : {}),
        };
      }
      // One that was taken out and came back is the same one.
      if (
        before === null &&
        takenOnBy(id, String(lastBefore.get(id, run.first)!.checkpoint))
      )
        return { stretch };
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
    /** The ID that a record has by now, which had this one at a number. */
    idNow(id: string, end: number): string {
      let at = { id, end };
      for (;;) {
        const run = goneAfter.get(at.id, at.end) as unknown as Run | undefined,
          next = run && takenOnBy(at.id, run.checkpoint);
        if (!next) return at.id;
        at = { id: next, end: run.last };
      }
    },
  };
}
function hadBefore(body: string | null | undefined): string | undefined {
  if (!body?.includes('"previousIds"')) return undefined;
  const item: unknown = JSON.parse(body),
    had = object(item) ? item.previousIds : undefined;
  return Array.isArray(had) && had.length ? String(had.at(-1)) : undefined;
}
