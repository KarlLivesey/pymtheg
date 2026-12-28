// SPDX-License-Identifier: MIT
/** A save is done once, however often it is sent: whoever sends it gives it a
 * key, and what became of a key is remembered here for as long as this Studio
 * runs. An answer that was lost on its way, or a second press while the first
 * is still being saved, then does nothing more. */
import { z } from "zod";
import { PlanVersionError } from "../architecture/plan-versions.js";

export const sentOnce = z
  .object({
    key: z.string().uuid(),
    /** It was sent before, as far as the sender knows. */
    again: z.boolean(),
    /** What became of it is asked, by the page that sent it: nothing is done. */
    asks: z.boolean().optional(),
  })
  .strict();
export type SentOnce = z.infer<typeof sentOnce>;

/** It was sent before, and nobody knows what became of it. */
export const notKnown = Symbol("not known");
/** It never came, and does nothing if it still does. */
export const neverCame = Symbol("never came");

/** What is sent back of it. */
export const answerOf = <T>(done: T | typeof notKnown | typeof neverCame) =>
  done === notKnown
    ? { notKnown: true as const }
    : done === neverCame
      ? { neverCame: true as const }
      : done;

type Outcome = { done: Promise<unknown> } | { refused: unknown } | "void";
interface Kept {
  known: Map<string, Outcome>;
  /** Some are forgotten: one that is not known here may be one of them. */
  hasForgotten: boolean;
}
const mostKept = 500;
const kept = new WeakMap<object, Kept>();

export async function doneOnce<T>(
  /** Whose memory it is: one Studio's. A page speaks to that one alone, as its
   * session ends with it. */
  owner: object,
  { key, again, asks }: SentOnce,
  save: () => Promise<T>,
): Promise<T | typeof notKnown | typeof neverCame> {
  const memory: Kept = kept.get(owner) ?? {
    known: new Map<string, Outcome>(),
    hasForgotten: false,
  };
  kept.set(owner, memory);
  const { known } = memory;
  const keep = (outcome: Outcome) => {
    known.set(key, outcome);
    for (const old of known.keys()) {
      if (known.size <= mostKept) break;
      known.delete(old);
      memory.hasForgotten = true;
    }
  };
  const before = known.get(key);
  if (before === "void") return neverCame;
  if (before && "done" in before) {
    if (!asks) return before.done as Promise<T | typeof notKnown>;
    try {
      return (await before.done) as T | typeof notKnown;
    } catch (error) {
      if (isRefusal(error)) throw error;
      return notKnown;
    }
  }
  if (asks) {
    if (before) throw before.refused;
    if (memory.hasForgotten) return notKnown;
    keep("void");
    return neverCame;
  }
  if (!before && again) return notKnown;
  const saving = save();
  keep({ done: saving });
  try {
    return await saving;
  } catch (error) {
    // What was refused was not saved. Any other failure can come after it was.
    keep(
      isRefusal(error)
        ? { refused: error }
        : { done: Promise.resolve(notKnown) },
    );
    throw error;
  }
}

const isRefusal = (error: unknown) =>
  error instanceof PlanVersionError ||
  (error instanceof Error &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status < 500);
