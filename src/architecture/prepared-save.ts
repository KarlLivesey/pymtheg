// SPDX-License-Identifier: MIT
/**
 * A save prepared on the thread that saves, from views (view.ts) of the
 * head and of the next design, neither holding the native plan's records
 * whole: the head's read where the store keeps them (the rows), the next
 * design's from the rows of the pages it left alone and the text of those
 * it changed. Its checks against the head, and its recorded-history records
 * as the changes over the head's (record-changes.ts). The next design is
 * indexed with its documents by path, the order a stored revision is read
 * in, so what it records is what a later read of it gives.
 */
import { documentHash } from "./stored-document.js";
import {
  commitIndexChanges,
  eachRecord,
  type RecordedHistory,
} from "../storage/recorded-history.js";
import { nativeRecordsOfRows } from "./native-rows.js";
import { overlayView } from "./overlay-view.js";
import { planRecordNameProblem } from "./design-text.js";
import {
  mergeNative,
  nativeRecordsOfDocuments,
  type NativeRecords,
} from "./native-records.js";
import {
  planningIntegrityRegression,
  removedRecords,
} from "./planning-integrity.js";
import {
  affectedRecords,
  indexRecordChanges,
  type AffectedRecords,
} from "./record-changes.js";
import type { ArchitectureDocument, FrozenIndex } from "./schema.js";
import type { ResidentIndex } from "./model.js";
import {
  nativeDocumentsOf,
  residentSide,
  storeNativeRecords,
  storeRecordSide,
  type ArchitectureStore,
} from "./store.js";
import { indexView } from "./view.js";
import { headingRegistryPath } from "./headings.js";
import { prepareHeadingIdentities } from "./heading-identities.js";
import { nativeSql } from "./import-merge.js";
import { planRowsFresh } from "./plan-rows.js";
import { documentPlanItems, jsonDocument } from "./plan-text.js";
import { storeActiveRevisionId } from "./store.js";

export interface PreparedSave {
  /** The next snapshot's identity (its index's `snapshotHash` or ID). */
  id: string;
  documents: FrozenIndex["documents"];
  warnings: string[];
  /** Why a native plan record cannot name its design file, or null. */
  nameProblem: string | null;
  /** Why the planning rules refuse the change, or null. */
  regression: string | null;
  /** Planning records the head has and the next design does not. */
  removed: string[];
  /** The next design's index without its native plan's records, and that
   * plan's documents: once saved, its revision is read as this with the
   * records from the rows (store.ts `keepPreparedSide`), not indexed again. */
  resident: ResidentIndex;
  nativePaths: readonly string[];
  /** Records the save in recorded history, in its checkpoint's transaction. */
  record(
    history: RecordedHistory,
    checkpoint: string,
    snapshot: string,
    time: string,
  ): void;
}

/** Paths in the order a stored revision lists them (SQLite's, by bytes). */
const byPath = (a: ArchitectureDocument, b: ArchitectureDocument) =>
  Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

/** The save of `documents` (prepared: heading identities given) over the
 * revision `head` of `store` (null for a first save). */
export function prepareSave(
  store: ArchitectureStore,
  head: string | null,
  documents: readonly ArchitectureDocument[],
  /** The stored documents among `documents` are the head's and were just
   * checked (`checkStoredDocuments`). */
  textsChecked = false,
): PreparedSave {
  const before = head === null ? null : storeRecordSide(store, head);
  if (head !== null && !before)
    throw Error(`Architecture revision ${head} not found`);
  const next = [...documents].sort(byPath);
  const held = new Map(
    before?.side.view.documents.map((d) => [d.path, d.hash]) ?? [],
  );
  const changed = new Set(
    next
      .filter((d) => held.get(d.path) !== documentHash(undefined, d))
      .map((d) => d.path),
  );
  const paths = new Set(next.map((d) => d.path));
  for (const path of held.keys()) if (!paths.has(path)) changed.add(path);
  const native = nativeDocumentsOf(next);
  const kept = native.filter((path) => !changed.has(path));
  const unchanged: NativeRecords =
    head !== null && kept.length
      ? storeNativeRecords(store, head, kept)
      : nativeRecordsOfDocuments([], new Set());
  const after = residentSide(
    store,
    next,
    mergeNative(
      unchanged,
      nativeRecordsOfDocuments(
        next,
        new Set(native.filter((path) => changed.has(path))),
      ),
      next.map((d) => d.path),
    ),
    { textsChecked },
  );
  const { view } = after;
  const index = after.resident.index;
  const empty = indexView({ ...index, entities: [], edges: [] });
  // The records the save can have touched, on each side (outside them the
  // two designs are the same): the checks and the recorded changes read
  // only these, found now, before the save's transaction moves the rows on.
  // A first save touches every record.
  const affected = before && affectedRecords(before.side, after, changed);
  const touched = (side: AffectedRecords) =>
    indexView({ ...index, entities: side.entities, edges: side.edges });
  const [was, now] = affected
    ? [touched(affected.before), touched(affected.after)]
    : [empty, view];
  const changes = before
    ? indexRecordChanges(before.side, after, changed, affected!)
    : { changed: [], gone: [] };
  return {
    id: index.snapshotHash ?? index.id,
    documents: view.documents,
    warnings: [...view.warnings],
    // Every native record's ID must name its design file; a name is at
    // least as many bytes as the ID and at most three times as many, so
    // only IDs over 83 bytes can be too long, read from every page at once.
    nameProblem: planRecordNameProblem(
      after.native
        .withLongId(83)
        .map((r) => ({ id: "plan:" + r.item.id, document: r.path })),
      next,
    ),
    // A first save is checked against an empty design, as any later save
    // is against its head: duplicate IDs and the other planning rules hold
    // from the start.
    regression: planningIntegrityRegression(was, now, {
      before: before?.side.view ?? empty,
      after: view,
    }),
    removed: before ? removedRecords(was, now) : [],
    resident: after.resident,
    nativePaths: after.native.paths,
    record: (history, checkpoint, snapshot, time) =>
      commitIndexChanges(
        history,
        changes,
        before?.snapshot ?? null,
        // Every record, when the store does not hold the head's: read in
        // the save's transaction, where the rows already hold the next
        // design, a page at a time.
        () => {
          const written = overlayView(
            after.resident,
            nativeRecordsOfRows(history.db, after.native.paths),
          );
          return eachRecord(
            written.documents,
            written.entities(),
            written.edges(),
          );
        },
        view.documents.map((d) => d.path),
        checkpoint,
        snapshot,
        time,
      ),
  };
}

/** `prepareHeadingIdentities` with the results `store` keeps per document,
 * which `prepareSave` then indexes from. */
export function prepareStoreHeadings(
  store: ArchitectureStore,
  current: readonly ArchitectureDocument[],
  next: readonly ArchitectureDocument[],
  linked: ReadonlySet<string>,
  /** As `prepareSave`'s, of `current` too. */
  textsChecked: boolean,
): ArchitectureDocument[] {
  const cache = store.residentCache;
  cache.textsChecked = textsChecked;
  try {
    return prepareHeadingIdentities(current, next, cache, linked);
  } finally {
    cache.textsChecked = false;
  }
}

/** The heading IDs of the revision `head` (its headings, and those its
 * heading registry names as move candidates) that a planning record of
 * `next` links to: what preparing heading identities asks of the plans
 * (`prepareHeadingIdentities`), found without reading every plan. The plans
 * `next` holds unchanged from `current` are asked of the rows while they
 * reflect `head`; the others are read. */
export function linkedHeadings(
  store: ArchitectureStore,
  head: string | null,
  current: readonly ArchitectureDocument[],
  next: readonly ArchitectureDocument[],
): string[] {
  const ids = new Set<string>();
  const side = head === null ? null : storeRecordSide(store, head);
  for (const e of side?.side.resident.index.entities ?? [])
    if (e.kind === "heading") ids.add(e.id);
  const registry = current.find((d) => d.path === headingRegistryPath);
  try {
    const read = registry
      ? (JSON.parse(registry.text) as { moveCandidates?: { fromId: string }[] })
      : {};
    for (const candidate of read.moveCandidates ?? [])
      ids.add(candidate.fromId);
  } catch {
    /* An unreadable registry is reported where it is read. */
  }
  if (!ids.size) return [];
  const before = new Map(current.map((d) => [d.path, d]));
  const rows =
    head !== null &&
    storeActiveRevisionId(store) === head &&
    planRowsFresh(store.db);
  // The JSON documents the save leaves as they were, compared by hash so
  // an unchanged one is not read: the rows hold the links of those that
  // are plans (only a plan's text gives rows).
  const kept = rows
    ? next.filter((d) => {
        const was = before.get(d.path);
        return (
          jsonDocument(d.path) &&
          !!was &&
          documentHash(undefined, was) === documentHash(undefined, d)
        );
      })
    : [];
  const linked = new Set<string>();
  if (kept.length)
    for (const r of store.db
      .prepare(
        `SELECT DISTINCT target FROM plan_record_links WHERE target IN (SELECT value FROM json_each(?)) AND ${nativeSql(
          kept.map((d) => d.path),
          "document",
        )}`,
      )
      .all(JSON.stringify([...ids])))
      linked.add(String(r.target));
  const read = new Set(kept);
  // As the heading prepare reads a plan.
  for (const d of next) {
    // Only a JSON document can be a plan, and a page the rows read for it is
    // not read again.
    if (!jsonDocument(d.path) || read.has(d)) continue;
    // Read as the index reads a plan (invalid data it reports).
    for (const item of documentPlanItems(d.path, d.text))
      for (const link of item.links)
        if (ids.has(link.target)) linked.add(link.target);
  }
  return [...linked];
}
