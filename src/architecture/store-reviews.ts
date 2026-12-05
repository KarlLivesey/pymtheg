// SPDX-License-Identifier: MIT
/** Checkpoint listing and branch acknowledgements (reviews and withdrawals). */
import { beginImmediate } from "../storage/write-lock.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync as Database } from "node:sqlite";
import { hash } from "../shared/identity.js";
import {
  recordedNow,
  recordChange,
  type RecordedHistory,
} from "../storage/recorded-history.js";
import {
  acknowledgementSchema,
  withdrawalEvents,
  type Acknowledgement,
} from "./acknowledgements.js";
import { ArchitectureConflict } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import { retainedBytes } from "./store-accounting.js";
import { branchOf } from "./store-revisions.js";

export const legacyAcknowledgement = (
  tip: string,
  against: string,
): Acknowledgement => ({
  id: hash("legacy-review:" + tip + ":" + against),
  against,
});

export function reviewHistory(
  db: Database,
  version: number,
  checkpoint: string,
  offset = 0,
  limit = 20,
) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    throw Error("Choose a review page size from 1 to 50");
  if (version < 6) return { items: [], total: 0, offset, nextOffset: null };
  if (version === 6) {
    const total = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM checkpoint_reviews WHERE checkpoint=?",
        )
        .get(checkpoint)?.n ?? 0,
    );
    const items = db
      .prepare(
        "SELECT against FROM checkpoint_reviews WHERE checkpoint=? ORDER BY against LIMIT ? OFFSET ?",
      )
      .all(checkpoint, limit, offset)
      .map((row) => ({
        ...legacyAcknowledgement(checkpoint, String(row.against)),
        withdrawalCount: 0,
      }));
    return {
      items,
      total,
      offset,
      nextOffset: offset + limit < total ? offset + limit : null,
    };
  }
  const total = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM acknowledgement_records WHERE checkpoint=? AND json_extract(record,'$.compatibilityOnly') IS NOT 1",
      )
      .get(checkpoint)?.n ?? 0,
  );
  const items = db
    .prepare(
      "SELECT record FROM acknowledgement_records WHERE checkpoint=? AND json_extract(record,'$.compatibilityOnly') IS NOT 1 ORDER BY (json_extract(record,'$.withdrawal') IS NOT NULL),id LIMIT ? OFFSET ?",
    )
    .all(checkpoint, limit, offset)
    .map((row) => {
      const record = acknowledgementSchema.parse(
        JSON.parse(String(row.record)),
      );
      const summary = {
        ...record,
        withdrawalCount: withdrawalEvents(record).length,
      };
      delete summary.additionalWithdrawals;
      return summary;
    });
  return {
    items,
    total,
    offset,
    nextOffset: offset + limit < total ? offset + limit : null,
  };
}

export function withdrawalHistory(
  db: Database,
  version: number,
  id: string,
  offset = 0,
  limit = 20,
) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    throw Error("Choose a withdrawal page size from 1 to 50");
  if (version < 7)
    throw new ArchitectureConflict(
      "This legacy store has no individual withdrawal records",
    );
  const row = db
    .prepare("SELECT record FROM acknowledgement_records WHERE id=?")
    .get(id);
  if (!row) throw new ArchitectureConflict("Branch acknowledgement not found");
  const items = withdrawalEvents(
    acknowledgementSchema.parse(JSON.parse(String(row.record))),
  );
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    offset,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}

export function reviewBranch(
  db: Database,
  recorded: RecordedHistory,
  version: number,
  tip: string,
  expectedActive: string,
  metadata: { reviewer?: string; reason?: string } = {},
) {
  beginImmediate(db);
  try {
    const active = db
      .prepare("SELECT value FROM meta WHERE key='active'")
      .get()?.value;
    if (active !== expectedActive)
      throw new ArchitectureConflict(
        "The current version changed. Review this branch against the new version.",
      );
    const branch = branchOf(db, version, expectedActive, tip);
    if (!branch || branch.lineage !== "recorded")
      throw new ArchitectureConflict(
        "Choose a separate branch with recorded lineage. Unknown history cannot be classified as a conflicting branch.",
      );
    if (retainedBytes(db, version) + 128 > architectureLimits.retainedBytes)
      throw Error("Retained-content quota exceeded");
    if (!branch.reviewed) {
      const record = acknowledgementSchema.parse({
        id: hash("review:" + randomUUID()),
        against: expectedActive,
        ...metadata,
        created: recordedNow(recorded),
      });
      if (
        retainedBytes(db, version) + Buffer.byteLength(JSON.stringify(record)) >
        architectureLimits.retainedBytes
      )
        throw Error("Retained-content quota exceeded");
      db.prepare("INSERT INTO acknowledgement_records VALUES(?,?,?,?)").run(
        record.id,
        tip,
        expectedActive,
        JSON.stringify(record),
      );
      recordChange(
        recorded,
        "acknowledgement",
        record.id,
        record,
        expectedActive,
      );
      db.prepare("INSERT OR IGNORE INTO checkpoint_reviews VALUES(?,?)").run(
        tip,
        expectedActive,
      );
    }
    db.exec("COMMIT");
    return { tip, against: expectedActive, reviewed: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function withdrawBranchReview(
  db: Database,
  recorded: RecordedHistory,
  version: number,
  id: string,
  expectedActive: string,
  metadata: { reviewer?: string; reason?: string } = {},
) {
  beginImmediate(db);
  try {
    if (
      db.prepare("SELECT value FROM meta WHERE key='active'").get()?.value !==
      expectedActive
    )
      throw new ArchitectureConflict(
        "The current version changed. Review the acknowledgement again.",
      );
    const row = db
      .prepare(
        "SELECT checkpoint,record FROM acknowledgement_records WHERE id=?",
      )
      .get(id);
    if (!row)
      throw new ArchitectureConflict("Branch acknowledgement not found");
    const original = acknowledgementSchema.parse(
      JSON.parse(String(row.record)),
    );
    if (!original.withdrawal) {
      const withdrawal = { ...metadata, created: recordedNow(recorded) },
        record = acknowledgementSchema.parse({ ...original, withdrawal });
      db.prepare("UPDATE acknowledgement_records SET record=? WHERE id=?").run(
        JSON.stringify(record),
        id,
      );
      recordChange(recorded, "acknowledgement", id, record, expectedActive);
      // A legacy pair-only archive must not resurrect a withdrawn acknowledgement.
      const legacy = legacyAcknowledgement(
        String(row.checkpoint),
        original.against,
      );
      const existing = db
        .prepare("SELECT record FROM acknowledgement_records WHERE id=?")
        .get(legacy.id);
      if (!existing)
        db.prepare("INSERT INTO acknowledgement_records VALUES(?,?,?,?)").run(
          legacy.id,
          String(row.checkpoint),
          legacy.against,
          JSON.stringify({
            ...legacy,
            withdrawal,
            compatibilityOnly: true,
          }),
        );
      else {
        const parsed = acknowledgementSchema.parse(
          JSON.parse(String(existing.record)),
        );
        if (!parsed.withdrawal)
          db.prepare(
            "UPDATE acknowledgement_records SET record=? WHERE id=?",
          ).run(JSON.stringify({ ...parsed, withdrawal }), legacy.id);
      }
      syncAcknowledgements(db);
    }
    if (retainedBytes(db, version) > architectureLimits.retainedBytes)
      throw Error("Retained-content quota exceeded");
    db.exec("COMMIT");
    return { id, withdrawn: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Rebuilds the reviewed pairs from the acknowledgement records that are not withdrawn. */
export function syncAcknowledgements(db: Database) {
  db.exec("DELETE FROM checkpoint_reviews");
  // One record at a time: any number of records and withdrawals.
  for (const row of db
    .prepare("SELECT checkpoint,against,record FROM acknowledgement_records")
    .iterate()) {
    const record = acknowledgementSchema.parse(JSON.parse(String(row.record)));
    if (!record.withdrawal)
      db.prepare("INSERT OR IGNORE INTO checkpoint_reviews VALUES(?,?)").run(
        String(row.checkpoint),
        String(row.against),
      );
  }
}
