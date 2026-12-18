// SPDX-License-Identifier: MIT
/** History limits are project settings. Re-read them under the write lock
 * so changing the policy also affects an already open Studio session. */
import { readFileSync, statSync } from "node:fs";
import type { DatabaseSync as Database } from "node:sqlite";
import { historyLimits } from "../shared/config.js";
import { parseIntegerJson } from "../shared/integer-json.js";
import { decodeUtf8 } from "../shared/text.js";
import { storagePath } from "../storage/local.js";
import { packedText } from "../storage/packed-text.js";
import { sourceRegistryPath } from "./import-merge.js";
import {
  checkHistorySpace,
  retainedBytes,
  storedVersion,
} from "./store-accounting.js";

export function historyPolicy(root: string) {
  const file = storagePath(root, "settings");
  try {
    if (statSync(file).size > 2 * 1024 * 1024)
      throw Error("Project configuration exceeds 2 MiB");
    const settings = parseIntegerJson(decodeUtf8(readFileSync(file), file)) as {
      history?: unknown;
    };
    const { softBytes, hardBytes } = historyLimits(
      settings.history === undefined ? {} : settings.history,
    );
    return {
      hard: hardBytes ?? null,
      soft:
        softBytes ??
        (hardBytes === undefined ? null : Math.floor(hardBytes * 0.8)),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { soft: null, hard: null };
  }
}

/** Repack older text once, streaming one stored piece at a time. A preview
 * scans the same immutable rows on the attached read-only database. Only a
 * real save advances the cursors, in the same transaction as the changes.
 * The last receipt is still being written and contains fresh IDs and a time.
 * Compact it on a later save so a preview measures exactly the same bytes. */
export function reclaimHistory(db: Database, original = false) {
  const schema = original ? "original" : "main";
  const cursor = db.prepare(`SELECT value FROM ${schema}.meta WHERE key=?`);
  const mark = db.prepare(
    "INSERT OR REPLACE INTO main.meta(key,value) VALUES(?,?)",
  );
  let reclaimed = 0;
  function compact(table: string, column: string, isReceipt = false) {
    const key = "packed-through-" + table;
    const last = Number(cursor.get(key)?.value ?? 0);
    const bound = Number(
      db
        .prepare(`SELECT coalesce(max(rowid),0) AS n FROM ${schema}.${table}`)
        .get()!.n,
    );
    let through = isReceipt && !original ? bound - 1 : bound;
    // The current registry can include a fresh random folder ID. It will
    // have a stable compressed size once it belongs to an older snapshot.
    if (table === "blobs") {
      const active = db
        .prepare(
          `SELECT b.rowid AS held FROM ${schema}.blobs b
        WHERE b.hash=(SELECT d.hash FROM main.documents d JOIN main.checkpoints c ON c.snapshot=d.revision
          WHERE c.id=(SELECT value FROM main.meta WHERE key='active') AND d.path=?)
          AND b.parts IS NULL AND typeof(b.text)='text'`,
        )
        .get(sourceRegistryPath);
      if (active) through = Math.min(through, Number(active.held) - 1);
    }
    if (through <= last) return;
    const rows =
      db.prepare(`SELECT rowid AS heldRow, ${column} AS content FROM ${schema}.${table}
      WHERE rowid>? AND rowid<=? AND typeof(${column})='text' ORDER BY rowid`);
    const write = db.prepare(
      `UPDATE main.${table} SET ${column}=? WHERE rowid=?`,
    );
    for (const row of rows.iterate(last, through)) {
      const text = String(row.content);
      const data = packedText(text);
      if (typeof data === "string") continue;
      reclaimed += Buffer.byteLength(text) - data.length;
      if (!original) write.run(data, Number(row.heldRow));
    }
    if (isReceipt) {
      const parts =
        db.prepare(`SELECT p.change,p.part,p.text FROM ${schema}.recorded_changes r
        JOIN ${schema}.recorded_change_parts p ON p.change=r.id
        WHERE r.rowid>? AND r.rowid<=? AND typeof(p.text)='text'`);
      const save = db.prepare(
        "UPDATE main.recorded_change_parts SET text=? WHERE change=? AND part=?",
      );
      for (const row of parts.iterate(last, through)) {
        const text = String(row.text);
        const data = packedText(text);
        if (typeof data === "string") continue;
        reclaimed += Buffer.byteLength(text) - data.length;
        if (!original) save.run(data, String(row.change), Number(row.part));
      }
    }
    if (!original) mark.run(key, String(through));
  }
  compact("blobs", "text");
  compact("blob_chunks", "text");
  if (
    db
      .prepare(
        `SELECT 1 FROM ${schema}.sqlite_master WHERE name='plan_record_history'`,
      )
      .get()
  )
    compact("plan_record_history", "body");
  compact("recorded_changes", "body", true);
  return reclaimed;
}

export function enforceHistorySpace(db: Database, root: string) {
  const policy = historyPolicy(root);
  if (policy.soft !== null) {
    const version = storedVersion(db, 10);
    if (retainedBytes(db, version) >= policy.soft) reclaimHistory(db);
    if (policy.hard !== null && retainedBytes(db, version) > policy.hard)
      throw Error(
        "The design exceeds the configured history hard limit after compression. Review older revisions with pymtheg history prune or raise history.hardBytes. Nothing was saved.",
      );
  }
  checkHistorySpace(db);
}
