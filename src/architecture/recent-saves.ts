// SPDX-License-Identifier: MIT
/** The newest saves of the plan, each with who made it and the records it
 * changed, read from their end: nothing here reads a whole history. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { RecentSave, SavedBy } from "../shared/recent-saves.js";
import { loadSource } from "./design-contained-edit.js";

/** What a save made with Studio's form for one record calls itself. */
export const recordFormSource = "Edited planning record";

const savedBy = (source: string): SavedBy =>
  source === loadSource
    ? "files"
    : /\bover MCP\b/.test(source)
      ? "agent"
      : /\bby pymtheg\b/.test(source)
        ? "command"
        : source === recordFormSource || /\bin Studio$/.test(source)
          ? "studio"
          : null;

/** The newest `limit` saves, newest first, each with up to `named` records. */
export function recentSaves(
  db: Database,
  limit: number,
  named: number,
): RecentSave[] {
  const saves = db
    .prepare(
      "SELECT c.id, c.label, c.source, c.created FROM checkpoint_log AS l JOIN checkpoints AS c ON c.id = l.checkpoint ORDER BY l.ordinal DESC LIMIT ?",
    )
    .all(limit);
  const changes = recordChanges(
    db,
    new Set(saves.map((s) => String(s.id))),
    named,
  );
  return saves.map((s) => ({
    id: String(s.id),
    label: String(s.label),
    created: String(s.created),
    by: savedBy(String(s.source)),
    records: changes.get(String(s.id)) ?? { total: 0, change: null, first: [] },
  }));
}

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
  const first = db.prepare(
    "SELECT h.id, h.change, (SELECT r.title FROM plan_records AS r WHERE r.id = h.id LIMIT 1) AS title FROM plan_record_history AS h WHERE h.seq > ? AND h.seq <= ? ORDER BY h.seq LIMIT ?",
  );
  const other = db.prepare(
    "SELECT 1 FROM plan_record_history WHERE seq > ? AND seq <= ? AND change <> ? LIMIT 1",
  );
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
    const end = Number(last.seq),
      some = first.all(begin - 1, end, named).map((r) => ({
        id: String(r.id),
        title: r.title === null ? null : String(r.title),
        change: String(r.change),
      })),
      change = some[0]!.change;
    found.set(String(last.checkpoint), {
      total: end - begin + 1,
      change: other.get(begin - 1, end, change) ? null : change,
      first: some,
    });
    last = upTo.get(begin - 1);
  }
  return found;
}
