// SPDX-License-Identifier: MIT
/** What is noted while work is counted, each once and for every caller too:
 * the parts and ways of the count, and what it takes for granted. */
import { takenKey } from "../reporting/promises.js";
import type { Taken } from "../shared/taken.js";
import type { WorkPart, WorkWay } from "../shared/work-notes.js";

export type WorkNote =
  | { part: WorkPart }
  | { counted: WorkWay }
  | { taken: Taken };
export type WorkNotes = ReadonlyMap<string, WorkNote>;

export function noteWork(notes: Map<string, WorkNote>, note: WorkNote): void {
  const key =
    "part" in note
      ? `part ${note.part.of} ${note.part.says} ${note.part.amount}`
      : "counted" in note
        ? `${note.counted.way} ${note.counted.of}`
        : takenKey(note.taken);
  notes.set(key, note);
}

/** A part as what is taken for granted of its operation. */
function taken(
  { of, span, says, amount, overhead }: WorkPart,
  metric: string,
): Taken {
  const from = { of, span };
  if (says === "nothing")
    return { kind: "cost-not-named", ...from, what: metric };
  if (says === "timeout") return { kind: "timeout", ...from, what: amount! };
  return {
    kind: overhead ? "overhead" : "cost",
    ...from,
    what: `${metric}: ${says === "exact" ? "exactly" : "at most"} ${amount}`,
  };
}

/** The notes as a result has them. */
export function asResult(notes: WorkNotes, metric: string) {
  const parts: WorkPart[] = [],
    counted: WorkWay[] = [],
    takes: Taken[] = [];
  for (const note of notes.values())
    if ("part" in note) {
      parts.push(note.part);
      takes.push(taken(note.part, metric));
    } else if ("counted" in note) counted.push(note.counted);
    else takes.push(note.taken);
  return { parts, counted, takes };
}
