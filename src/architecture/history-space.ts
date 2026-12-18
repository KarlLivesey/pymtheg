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

/** Stream one stored piece at a time. An import preview can measure the
 * attached original, while a standalone preview reads the local store.
 * Only saves and explicit compaction write data and advance the cursors. */
export function reclaimHistory(
  db: Database,
  mode: "save" | "original" | "preview" | "compact" = "save",
  signal?: AbortSignal,
  onPiece?: () => void,
) {
  const schema = mode === "original" ? "original" : "main";
  const apply = mode === "save" || mode === "compact";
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
    // Only a save has a receipt or registry still being written. A
    // standalone compaction can include the last committed row too.
    const deferLast =
      mode === "save" &&
      (isReceipt || (table === "blobs" && cursor.get("defer-registry")));
    const through = deferLast ? bound - 1 : bound;
    if (through <= last) return;
    const rows =
      db.prepare(`SELECT rowid AS heldRow, ${column} AS content FROM ${schema}.${table}
      WHERE rowid>? AND rowid<=? AND typeof(${column})='text' ORDER BY rowid`);
    const write = db.prepare(
      `UPDATE main.${table} SET ${column}=? WHERE rowid=?`,
    );
    for (const row of rows.iterate(last, through)) {
      onPiece?.();
      signal?.throwIfAborted();
      const text = String(row.content);
      const data = packedText(text);
      if (typeof data === "string") continue;
      reclaimed += Buffer.byteLength(text) - data.length;
      if (apply) write.run(data, Number(row.heldRow));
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
        onPiece?.();
        signal?.throwIfAborted();
        const text = String(row.text);
        const data = packedText(text);
        if (typeof data === "string") continue;
        reclaimed += Buffer.byteLength(text) - data.length;
        if (apply) save.run(data, String(row.change), Number(row.part));
      }
    }
    if (apply) mark.run(key, String(through));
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
    let used = retainedBytes(db, version);
    if (used >= policy.soft) {
      const reclaimed = reclaimHistory(db);
      // Advancing compression cursors alone does not change the counted bytes.
      if (policy.hard !== null && reclaimed > 0)
        used = retainedBytes(db, version);
    }
    if (policy.hard !== null && used > policy.hard)
      throw Error(
        "The design exceeds the configured history hard limit after compression. Nothing was saved. Raise history.hardBytes or preview pruning with pymtheg history prune --keep N.",
      );
  }
  checkHistorySpace(db);
}
