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
  /** What the save called itself, where no record is known. */
  label: string;
}

const people = {
  studio: "You",
  agent: "An agent",
  command: "The command line",
  files: "Files from outside Studio",
} as const;

/** Two names, and how many more. */
const named = 2;

function clauses({ total, change, first }: RecentSave["records"]): Clause[] {
  if (!total) return [];
  // The same for all of them, or too many to have been told of each.
  if (change !== null || total > first.length)
    return [
      {
        verb: change ?? "changed",
        records: first.slice(0, named),
        more: total - Math.min(named, first.length),
      },
    ];
  return [...new Set(first.map((r) => r.change))].map((verb) => {
    const records = first.filter((r) => r.change === verb);
    return {
      verb,
      records: records.slice(0, named),
      more: Math.max(0, records.length - named),
    };
  });
}

/** The saves after `since` (all of them without it), newest first; those that
 * one made to the same records in a row are one. */
export function changesSince(
  saves: readonly RecentSave[],
  since: string | null,
): Change[] {
  const changes: Change[] = [];
  let last = "";
  for (const save of saves) {
    if (since !== null && save.created <= since) break;
    const same = JSON.stringify([
      save.by,
      save.records.total || save.label,
      save.records.first.map((r) => [r.id, r.change]),
    ]);
    if (same === last) continue;
    last = same;
    changes.push({
      id: save.id,
      created: save.created,
      who: save.by === null ? "" : people[save.by],
      what: clauses(save.records),
      label: save.label,
    });
  }
  return changes;
}

const day = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
/** "today", "yesterday", "12 December". */
function dayName(date: Date, now: Date) {
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString("en", {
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
