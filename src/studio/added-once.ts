// SPDX-License-Identifier: MIT
/** A new record is added once, however often it is sent: whoever writes it
 * gives it a key, and what became of a key is remembered here for as long as
 * this Studio runs. An answer that was lost on its way, or a second press while
 * the first is still being saved, then adds nothing more. */
import { PlanVersionError } from "../architecture/plan-versions.js";

export interface AddedRecord {
  /** The revision it was saved in. */
  id: string;
  record: string;
  title: string;
  /** Of the record as it was added (`contentHash`). */
  contentHash: string;
  /** Its entry in the open version (`entryDigest`); null: it is in none. */
  entry: string | null;
}
/** It was sent before, and nobody knows what became of it. */
export const notKnown = Symbol("not known");
type Outcome = AddedRecord | typeof notKnown;

const mostKept = 500;
type Known = Map<string, Promise<Outcome> | "refused">;
const kept = new WeakMap<object, Known>();

export async function addedOnce(
  /** Whose memory it is: one Studio's. */
  owner: object,
  /** `again`: it was sent before, as far as the sender knows. */
  { key, again }: { key: string; again: boolean },
  add: () => Promise<AddedRecord>,
): Promise<Outcome> {
  const known: Known = kept.get(owner) ?? (new Map() as Known);
  kept.set(owner, known);
  const before = known.get(key);
  if (before && before !== "refused") return before;
  if (!before && again) return notKnown;
  const adding = add();
  known.set(key, adding);
  for (const old of known.keys()) {
    if (known.size <= mostKept) break;
    known.delete(old);
  }
  try {
    return await adding;
  } catch (error) {
    // What was refused was not saved. Any other failure can come after it was.
    known.set(key, isRefusal(error) ? "refused" : Promise.resolve(notKnown));
    throw error;
  }
}

const isRefusal = (error: unknown) =>
  error instanceof PlanVersionError ||
  (error instanceof Error &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status < 500);
