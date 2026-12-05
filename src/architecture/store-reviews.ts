// SPDX-License-Identifier: MIT
/** Checkpoint listing and branch acknowledgements (reviews and withdrawals). */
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
import { branchReview } from "./branches.js";
import { ArchitectureConflict } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import { revisionSchema as importRevisionSchema } from "./schema.js";
import { retainedBytes } from "./store-accounting.js";

export const legacyAcknowledgement = (
  tip: string,
  against: string,
): Acknowledgement => ({
  id: hash("legacy-review:" + tip + ":" + against),
  against,
});

export function listRevisions(
  db: Database,
  version: number,
  includeRecords = true,
) {
  const rows = db
    .prepare(
      version >= 5
        ? "SELECT c.id,c.label,c.created,c.source,c.snapshot AS snapshotHash,p.checkpoint AS lineageKnown,p.parent AS parentId FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id LEFT JOIN checkpoint_parents p ON p.checkpoint=c.id ORDER BY l.ordinal DESC"
        : version >= 4
          ? "SELECT c.id,c.label,c.created,c.source,c.snapshot AS snapshotHash FROM checkpoints c JOIN checkpoint_log l ON l.checkpoint=c.id ORDER BY l.ordinal DESC"
          : version >= 3
            ? "SELECT id,label,created,source,snapshot AS snapshotHash FROM checkpoints ORDER BY rowid DESC"
            : "SELECT id,label,created,source,id AS snapshotHash FROM revisions ORDER BY created DESC,id",
    )
    .all();
  const reviews = new Map<string, string[]>();
  if (version >= 6)
    for (const row of db
      .prepare(
        "SELECT checkpoint,against FROM checkpoint_reviews ORDER BY checkpoint,against",
      )
      .all()) {
      const list = reviews.get(String(row.checkpoint)) ?? [];
      list.push(String(row.against));
      reviews.set(String(row.checkpoint), list);
    }
  const records = new Map<string, Acknowledgement[]>();
  if (version >= 7 && includeRecords)
    for (const row of db
      .prepare(
        "SELECT checkpoint,record FROM acknowledgement_records ORDER BY id",
      )
      .all()) {
      const list = records.get(String(row.checkpoint)) ?? [];
      list.push(acknowledgementSchema.parse(JSON.parse(String(row.record))));
      records.set(String(row.checkpoint), list);
    }
  const recordCounts = new Map<string, number>();
  if (version >= 7 && !includeRecords)
    for (const row of db
      .prepare(
        "SELECT checkpoint,count(*) AS n FROM acknowledgement_records WHERE json_extract(record,'$.compatibilityOnly') IS NOT 1 GROUP BY checkpoint",
      )
      .all())
      recordCounts.set(String(row.checkpoint), Number(row.n));
  if (version === 6 && !includeRecords)
    for (const [checkpoint, pairs] of reviews)
      recordCounts.set(checkpoint, pairs.length);
  return rows.map(({ lineageKnown, parentId, ...row }) =>
    importRevisionSchema.parse({
      ...row,
      ...(lineageKnown ? { parentId } : {}),
      ...(!includeRecords
        ? { reviewRecordCount: recordCounts.get(String(row.id)) ?? 0 }
        : {}),
      ...(version >= 7 && includeRecords
        ? { reviewRecords: records.get(String(row.id)) ?? [] }
        : {}),
      ...(reviews.has(String(row.id))
        ? { reviewedAgainst: reviews.get(String(row.id))! }
        : {}),
    }),
  );
}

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
  db.exec("BEGIN IMMEDIATE");
  try {
    const active = db
      .prepare("SELECT value FROM meta WHERE key='active'")
      .get()?.value;
    if (active !== expectedActive)
      throw new ArchitectureConflict(
        "The current version changed. Review this branch against the new version.",
      );
    const candidates = branchReview(
      listRevisions(db, version, false).map((row) =>
        importRevisionSchema.parse(row),
      ),
      expectedActive,
    );
    const branch = candidates.find((branch) => branch.id === tip);
    if (!branch || branch.lineage !== "recorded")
      throw new ArchitectureConflict(
        "Choose a separate branch with recorded lineage. Unknown history cannot be classified as a conflicting branch.",
      );
    if (
      Number(
        db.prepare("SELECT count(*) AS n FROM checkpoint_reviews").get()?.n,
      ) >= 10000 &&
      !branch.reviewed
    )
      throw Error("Branch review limit (10000) exceeded");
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
        Number(
          db.prepare("SELECT count(*) AS n FROM acknowledgement_records").get()
            ?.n,
        ) >= 10000
      )
        throw Error("Branch review record limit (10000) exceeded");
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
  db.exec("BEGIN IMMEDIATE");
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
    if (
      Number(
        db.prepare("SELECT count(*) AS n FROM acknowledgement_records").get()
          ?.n,
      ) > 10000
    )
      throw Error("Branch review record limit (10000) exceeded");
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
  let withdrawals = 0;
  db.exec("DELETE FROM checkpoint_reviews");
  for (const row of db
    .prepare("SELECT checkpoint,against,record FROM acknowledgement_records")
    .all()) {
    const record = acknowledgementSchema.parse(JSON.parse(String(row.record)));
    withdrawals += withdrawalEvents(record).length;
    if (withdrawals > 10000)
      throw Error("Branch withdrawal limit (10000) exceeded");
    if (!record.withdrawal)
      db.prepare("INSERT OR IGNORE INTO checkpoint_reviews VALUES(?,?)").run(
        String(row.checkpoint),
        String(row.against),
      );
  }
}
