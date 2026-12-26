// SPDX-License-Identifier: MIT
/** The newest saves of the plan, each with who made it and the records it
 * changed, read from their end: nothing here reads a whole history. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { RecentSave, SavedBy } from "../shared/recent-saves.js";
import { unpackText } from "../storage/packed-text.js";
import { loadSource } from "./design-contained-edit.js";
import { importedSaves } from "./imported-saves.js";
import { architectureLimits } from "./limits.js";

/** What only Studio's own server gives as the source of a save, for a person
 * at its page: never a default, so that no other caller has it unasked. */
export const personInStudio = "Saved by a person in Studio";

const savedBy = (source: string): SavedBy =>
  source === loadSource
    ? "files"
    : source === personInStudio
      ? "studio"
      : / over MCP \([a-z_]+\)$/.test(source)
        ? "agent"
        : /^\w+ by pymtheg\b/.test(source)
          ? "command"
          : null;

/** The newest `limit` saves, newest first, each with up to `named` records of
 * each kind of change. */
export function recentSaves(
  db: Database,
  limit: number,
  named: number,
): RecentSave[] {
  const saves = db
    .prepare(
      "SELECT l.ordinal, c.id, c.label, c.source, c.created FROM checkpoint_log AS l JOIN checkpoints AS c ON c.id = l.checkpoint ORDER BY l.ordinal DESC LIMIT ?",
    )
    .all(limit);
  const changes = recordChanges(
    db,
    new Set(saves.map((s) => String(s.id))),
    named,
  );
  const imported = importedSaves(db);
  return saves.map((s) => ({
    id: String(s.id),
    label: String(s.label),
    created: String(s.created),
    by: imported(Number(s.ordinal)) ? null : savedBy(String(s.source)),
    records: changes.get(String(s.id)) ?? { total: 0, counts: {}, first: [] },
  }));
}

/** Who saved a record last, and when, by its history. */
export function lastSaved(db: Database): (id: string) => LastSaved | undefined {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
      .get()
  )
    return () => undefined;
  const last = db.prepare(
    "SELECT c.source, c.created FROM plan_record_history AS h JOIN checkpoints AS c ON c.id = h.checkpoint WHERE h.id = ? ORDER BY h.seq DESC LIMIT 1",
  );
  return (id) => {
    const row = last.get(id);
    return (
      row && { by: savedBy(String(row.source)), created: String(row.created) }
    );
  };
}
interface LastSaved {
  by: SavedBy;
  created: string;
}

/** What a save changed never changes: only the titles are read again. Counting
 * a save of a hundred thousand records takes a while, once. */
type Run = Omit<RecentSave["records"], "first"> & {
  first: { id: string; change: string }[];
};
const runs = new Map<string, Run>();
const runsKept = 200;

/** What each of the newest `saves` changed. A save writes its changes in one
 * transaction, so they are numbered in one run: where a run begins is found by
 * halving, a few lookups by number however many records the save changed. */
function recordChanges(
  db: Database,
  saves: ReadonlySet<string>,
  named: number,
): Map<string, RecentSave["records"]> {
  const found = new Map<string, RecentSave["records"]>();
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
      .get()
  )
    return found;
  const upTo = db.prepare(
    "SELECT seq, checkpoint FROM plan_record_history WHERE seq <= ? ORDER BY seq DESC LIMIT 1",
  );
  const title = db.prepare(
    "SELECT title FROM plan_records WHERE id = ? LIMIT 1",
  );
  const readRun = runReader(db, named);
  let last = upTo.get(Number.MAX_SAFE_INTEGER);
  while (last && saves.has(String(last.checkpoint))) {
    let before = 0,
      begin = Number(last.seq);
    while (begin - before > 1) {
      const middle = Math.floor((before + begin) / 2),
        row = upTo.get(middle);
      if (row && row.checkpoint === last.checkpoint) begin = Number(row.seq);
      else before = middle;
    }
    const save = String(last.checkpoint);
    const key = `${named} ${save}`;
    let run = runs.get(key);
    if (!run) {
      runs.set(key, (run = readRun(begin, Number(last.seq))));
      if (runs.size > runsKept) runs.delete(runs.keys().next().value!);
    }
    found.set(save, {
      ...run,
      first: run.first.map((record) => {
        const now = title.get(record.id)?.title;
        return { ...record, title: typeof now === "string" ? now : null };
      }),
    });
    last = upTo.get(begin - 1);
  }
  return found;
}

/** Reads what one run of numbers changed. A record both removed and added in
 * it went from one of the plan's documents to another (a plan that grows
 * moves into pages): changed if its content is another, else no change. */
function runReader(db: Database, named: number) {
  const run = "h.seq BETWEEN ?1 AND ?2";
  const counted = db.prepare(
    `SELECT h.change, count(*) AS n FROM plan_record_history AS h WHERE ${run} GROUP BY h.change`,
  );
  const twice = db.prepare(
    `SELECT h.id FROM plan_record_history AS h WHERE ${run} GROUP BY h.id HAVING sum(h.change = 'removed') = 1 AND sum(h.change = 'added') = 1`,
  );
  const bodies = db.prepare(
    `SELECT (SELECT body FROM plan_record_history AS h WHERE h.id = ?3 AND ${run} AND change = 'added') AS now, (SELECT body FROM plan_record_history WHERE id = ?3 AND seq < ?1 AND body IS NOT NULL ORDER BY seq DESC LIMIT 1) AS was`,
  );
  const first = db.prepare(
    `SELECT h.id FROM plan_record_history AS h WHERE ${run} AND h.change = ?3 AND h.id NOT IN (SELECT value FROM json_each(?4)) ORDER BY h.seq LIMIT ?5`,
  );
  const text = (body: unknown) =>
    unpackText(body, architectureLimits.documentBytes);
  return (begin: number, end: number): Run => {
    const counts = new Map(
      counted.all(begin, end).map((r) => [String(r.change), Number(r.n)]),
    );
    const moved =
      counts.has("removed") && counts.has("added")
        ? twice.all(begin, end).map((r) => String(r.id))
        : [];
    // What it was before is not known where the history begins later: then
    // only that it moved.
    const edited = moved.filter((id) => {
      const { now, was } = bodies.get(begin, end, id)!;
      return was !== null && text(now) !== text(was);
    });
    const add = (change: string, n: number) =>
      counts.set(change, (counts.get(change) ?? 0) + n);
    add("removed", -moved.length);
    add("added", -moved.length);
    add("changed", edited.length);
    const records = edited
      .slice(0, named)
      .map((id) => ({ id, change: "changed" }));
    const told = records.length;
    const without = JSON.stringify(moved);
    for (const [change, n] of counts)
      if (n > 0)
        for (const r of first.all(
          begin,
          end,
          change,
          without,
          change === "changed" ? named - told : named,
        ))
          records.push({ id: String(r.id), change });
    const kept = [...counts].filter(([, n]) => n > 0);
    return {
      total: kept.reduce((sum, [, n]) => sum + n, 0),
      counts: Object.fromEntries(kept),
      first: records,
    };
  };
}
