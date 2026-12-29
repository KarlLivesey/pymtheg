// SPDX-License-Identifier: MIT
/** Reading a plan for longer than a moment. A reader keeps a writer waiting,
 * and the writer whoever wants to save, so no transaction is held for long: it
 * is ended and begun again between two pieces, and a save in between is found. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { CodeLinkOptions } from "./code-links-types.js";
import type { PlanCode } from "./plan-code.js";
import { withPlan } from "./plan-snapshot.js";
import type { PlanReading } from "./plan-version-shape.js";
import type { ArchitectureStore } from "./store.js";

/** The plan was saved while it was read. */
export class PlanMoved extends Error {}
/** How often a reading begins again because of that; the last one is made in
 * one piece, whatever is saved. */
export const attempts = 4;
/** How long the plan is read before a save may have it. */
const pieceMs = 15;

/** Tells whether nobody has saved anything since. */
export function unsaved(db: Database): () => boolean {
  const version = db.prepare("PRAGMA data_version");
  const saves = () => Number(version.get()!.data_version);
  const before = saves();
  return () => saves() === before;
}

/** What a reading calls between two pieces, with no row of a query still to
 * come: an open one keeps the plan from being saved, too. Without `same` it is
 * read in one piece. */
export function pausing(db: Database, same: (() => boolean) | undefined) {
  let since = performance.now();
  return () => {
    if (!same || performance.now() - since < pieceMs) return;
    db.exec("COMMIT");
    db.exec("BEGIN");
    if (!same()) throw new PlanMoved();
    since = performance.now();
  };
}

/** `withPlan` to read, in pieces, all of them of one state of the plan. */
export async function withPlanInPieces<T>(
  input: CodeLinkOptions & { orEmpty?: boolean },
  use: (
    store: ArchitectureStore,
    plan: PlanReading,
    code: PlanCode,
    pause: () => void,
  ) => T,
): Promise<T> {
  for (let attempt = 1; ; attempt++)
    try {
      return await withPlan(input, false, (store, plan, code) =>
        use(
          store,
          plan,
          code,
          pausing(store.db, attempt < attempts ? unsaved(store.db) : undefined),
        ),
      );
    } catch (error) {
      if (!(error instanceof PlanMoved)) throw error;
    }
}
