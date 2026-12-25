// SPDX-License-Identifier: MIT
// What changed since someone was last here, in one kind of sentence for
// everyone: who, then what happened to which records.
import type { RecentSave } from "../../../src/shared/recent-saves";

export type SavedRecord = RecentSave["records"]["first"][number];
export interface Clause {
  /** "added", "changed", "removed". */
  verb: string;
  records: SavedRecord[];
  /** How many there are beside them. */
  more: number;
}
export interface Change {
  id: string;
  created: string;
  who: string;
  what: Clause[];
  /** What the saves called themselves, where no record is known. */
  labels: string[];
}

const people = {
  studio: "You",
  agent: "An agent",
  command: "The command line",
  files: "Files from outside Studio",
} as const;

/** Two names, and how many more. */
export const named = 2;
/** Saves by the same one, none later than this after the one before, are one
 * piece of work. */
const burstMs = 60_000;

/** Saves told of in one line, newest first. */
interface Burst {
  newest: RecentSave;
  oldest: RecentSave;
  /** Every record they changed, by its last change; null when one of them
   * changed more than it was told of. */
  all: Map<string, SavedRecord> | null;
  labels: string[];
}

const everyRecord = ({ total, first }: RecentSave["records"]) =>
  total === first.length ? new Map(first.map((r) => [r.id, r])) : null;

/** Takes `save`, the one before the burst's, into it, if it is of the same
 * piece of work and what both did can still be counted. */
function joined(burst: Burst, save: RecentSave): boolean {
  const { oldest, all } = burst;
  if (save.by === null || save.by !== oldest.by) return false;
  // The same save again, however long after.
  const same =
    !!save.records.total &&
    JSON.stringify(save.records) === JSON.stringify(oldest.records);
  if (!same) {
    const records = everyRecord(save.records);
    if (
      Date.parse(oldest.created) - Date.parse(save.created) > burstMs ||
      !records ||
      !all ||
      !records.size !== !all.size
    )
      return false;
    for (const [id, record] of records) {
      const later = all.get(id);
      // Added and then changed is added; else the last word counts.
      if (!later) all.set(id, record);
      else if (record.change === "added" && later.change === "changed")
        all.set(id, { ...later, change: "added" });
    }
    if (!burst.labels.includes(save.label)) burst.labels.push(save.label);
  }
  burst.oldest = save;
  return true;
}

function clauses({ newest, all }: Burst): Clause[] {
  const clause = (verb: string, records: SavedRecord[], total: number) => ({
    verb,
    records: records.slice(0, named),
    more: total - Math.min(named, records.length),
  });
  if (all) {
    const records = [...all.values()];
    return [...new Set(records.map((r) => r.change))].map((verb) => {
      const some = records.filter((r) => r.change === verb);
      return clause(verb, some, some.length);
    });
  }
  const { counts, first } = newest.records;
  return Object.entries(counts).map(([verb, n]) =>
    clause(
      verb,
      first.filter((r) => r.change === verb),
      n,
    ),
  );
}

/** What was done after `since` (all of it without it), newest first. */
export function changesSince(
  saves: readonly RecentSave[],
  since: string | null,
): Change[] {
  const bursts: Burst[] = [];
  for (const save of saves) {
    // Not the end: an imported history stands before older saves with the
    // times it was made at.
    if (since !== null && save.created <= since) continue;
    const last = bursts.at(-1);
    if (last && joined(last, save)) continue;
    bursts.push({
      newest: save,
      oldest: save,
      all: everyRecord(save.records),
      labels: [save.label],
    });
  }
  return bursts.map((burst) => ({
    id: burst.newest.id,
    created: burst.newest.created,
    who: burst.newest.by === null ? "" : people[burst.newest.by],
    what: clauses(burst),
    labels: burst.labels,
  }));
}

const day = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
/** "today", "yesterday", "12 December". */
function dayName(date: Date, now: Date) {
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
const clock = (date: Date) =>
  date.toLocaleTimeString("en", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
/** "yesterday, 17:40". */
export const moment = (iso: string, now = new Date()) =>
  `${dayName(new Date(iso), now)}, ${clock(new Date(iso))}`;
/** The time today, the day before that. */
export const shortMoment = (iso: string, now = new Date()) =>
  day(new Date(iso)) === day(now)
    ? clock(new Date(iso))
    : dayName(new Date(iso), now);
