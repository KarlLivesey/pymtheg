// SPDX-License-Identifier: MIT
/** Reading and changing plan versions.
 *
 * Reads take the head revision of `architecture/plan.json` (the planning
 * records); code links are read a record at a time and resolved against one
 * synced graph snapshot (`plan-code.ts`); versions and entries come from
 * their tables a page or a row at a time (`plan-versions-table.ts`). A change
 * that writes records (a new record, a note, a connection) is a plan
 * checkpoint through Studio's revision-checked document edit; the version
 * change itself is one table transaction. Every function returns plain
 * JSON-safe data for CLI, MCP and Studio wrappers. */
import { sourceRegistry, sourceRegistryPath } from "./import-merge.js";
import { localPaths } from "./design-local.js";
import {
  privateConflictsAt,
  projectRoot,
  withStore,
} from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  readStoreDocument,
  readStoreIndexKept,
  storeActiveRevisionId,
  storeDocumentHashes,
  storeHasDocument,
} from "./store.js";
import {
  documentRecordInputs,
  headingRegistryPath,
  type DocumentRecords,
} from "./plan-from-document.js";
import { PlanVersionError } from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { readPlanAt, readPlanDocument } from "./plan-snapshot.js";
import { bare } from "./plan-records-read.js";
import {
  applyPlanVersionChange,
  type ChangePlanVersionInput,
  type PlanVersionResult,
} from "./plan-version-change.js";
import type { PlanVersionStatus } from "./plan-version-status.js";

export {
  type ChangePlanVersionInput,
  type PlanVersionChange,
} from "./plan-version-change.js";

export {
  planToChange,
  saveRecords,
  type ImportedRecord,
  type RecordReadInput,
  type RecordWriteInput,
} from "./plan-record-checkpoint.js";

export {
  planCodeStatuses,
  planItemDetail,
  planQuestionAnswers,
  type PlanItemDetail,
  type PlanItemDetailInput,
} from "./plan-item-reads.js";

export {
  planItemsWithCodeAt,
  planItemsWithCodeAtPaths,
  plannedAtPath,
  plannedAtPaths,
  plannedParts,
  plannedPartsInVersion,
  plannedUnplaced,
  planVersionConnections,
  recordsLinkedAt,
  visitItemsWithCodeAtPaths,
  visitUnplaced,
  visitVersionConnections,
  type AtPathAnswer,
  type CodeAtAnswer,
  type PlannedRow,
  type PlanPageInput,
} from "./plan-version-pages.js";

export {
  planVersionStatus,
  statusFrom,
  type MissingCode,
  type PlanVersionItem,
  type PlanVersionStatus,
  type PlanVersionStatusInput,
  type ProgressCounts,
  type StatusPage,
} from "./plan-version-status.js";

export {
  CodeBehind,
  PlanVersionError,
  planVersionsSchema,
  type EntryProgressState,
  type PlanVersion,
  type PlanVersionErrorCode,
} from "./plan-versions.js";

export {
  planReadHooks,
  planReadsCode,
  readPlanAt,
  requirePlanSnapshot,
  withPlan,
  type PlanReading,
  type PlanSnapshot,
} from "./plan-snapshot.js";

/** A page of every version, newest first, with each one's item count (the
 * rows `status` lists), and how many there are. Reads no code. */
export async function planVersionsPage(
  input: CodeLinkOptions,
  offset: number,
  limit: number,
): Promise<Pick<PlanVersionStatus, "versions" | "versionsTotal">> {
  const root = await projectRoot(input.root);
  // The page and its count in one read transaction: a version started
  // between them is in both or neither.
  return withStore(root, false, input.writer, (store) =>
    store
      ? readPlanAt(store, () => ({
          versions: table.versionsPage(store.db, offset, limit),
          versionsTotal: table.versionCount(store.db),
        }))
      : { versions: [], versionsTotal: 0 },
  );
}

/** Applies one change (`applyPlanVersionChange`); the reply also names
 * any path the shared design and a private source both hold
 * (design-local.ts), which the change kept shared. */
export async function changePlanVersion(input: ChangePlanVersionInput): Promise<
  PlanVersionResult & {
    privateConflicts?: string[];
    fromDocument?: DocumentRecords;
  }
> {
  // Check the explicit batch before merging it with document headings.
  // Otherwise a later entry for the same ID can silently replace an edit.
  if (input.action === "start" || input.action === "plan") {
    const positions = new Map<string, number>();
    for (const [index, row] of (input.items ?? []).entries()) {
      const id = bare(row.item);
      const first = positions.get(id);
      if (first !== undefined)
        throw new PlanVersionError(
          "invalid-input",
          `items[${first}] and items[${index}] both name ${id}. Combine the changes in one item. Nothing was saved.`,
          [id],
        );
      positions.set(id, index);
    }
  }
  // A document's headings, planned as records with the items given (an
  // item given for the same record adds to what its heading says).
  let fromDocument: DocumentRecords | undefined;
  if (
    (input.action === "start" || input.action === "plan") &&
    input.fromDocument
  ) {
    const found = await documentRecords(
      input,
      input.fromDocument,
      input.fromDocumentRevision,
    );
    fromDocument = found.report;
    const given = new Map(
      (input.items ?? []).map((i) => [bare(i.item), i] as const),
    );
    input = {
      ...input,
      items: [
        ...found.inputs.map((i) => ({ ...i, ...given.get(i.item) })),
        ...(input.items ?? []).filter(
          (i) => !found.inputs.some((f) => f.item === bare(i.item)),
        ),
      ],
    };
  }
  const result = {
    ...(await applyPlanVersionChange(input)),
    ...(fromDocument ? { fromDocument } : {}),
  };
  const conflicts = await privateConflictsAt(
    await projectRoot(input.root),
    input.writer,
  );
  return conflicts.length ? { ...result, privateConflicts: conflicts } : result;
}

/** The record inputs that plan a head document's headings, and what they
 * do (plan-from-document.ts). */
async function documentRecords(
  input: ChangePlanVersionInput,
  path: string,
  /** The revision the document was read at (see `fromDocumentRevision`). */
  shown: string | undefined,
) {
  return withStore(
    await projectRoot(input.root),
    false,
    input.writer,
    (store) => {
      const head = store && storeActiveRevisionId(store);
      if (!store || !head || !storeHasDocument(store, path, head))
        throw new PlanVersionError(
          "invalid-input",
          `No design document ${path}. Give a document path as read_architecture lists it (documents section), after importing it.`,
        );
      // As a document edit begun from that revision: its text then and now.
      if (
        shown !== undefined &&
        shown !== head &&
        storeDocumentHashes(store, shown).get(path) !==
          storeDocumentHashes(store, head).get(path)
      )
        throw new PlanVersionError(
          "conflict",
          `${path} changed since revision ${shown}, where it was read; nothing was planned. Read the document again and plan from what it says now.`,
        );
      const index = readStoreIndexKept(store, head)!;
      const ids = new Set(index.entities.map((e) => e.id));
      const found = documentRecordInputs(
        readStoreDocument(store, head, path),
        storeHasDocument(store, headingRegistryPath, head)
          ? readStoreDocument(store, head, headingRegistryPath)
          : undefined,
        readPlanDocument(store)?.plan.items ?? [],
        (id) => ids.has(id),
      );
      // Planning a private source's document is the user's own act; the
      // reply says the records it makes are shared and carry its text.
      const local = localPaths(
        sourceRegistry(
          storeHasDocument(store, sourceRegistryPath, head)
            ? [readStoreDocument(store, head, sourceRegistryPath)]
            : [],
        ),
        [path],
      );
      const carried = [...found.report.created, ...found.report.updated];
      if (local.has(path) && carried.length)
        found.report.privateText = `${path} is a document of a private source, which stays on this machine, but the records planned from it (${carried.slice(0, 5).join(", ")}${carried.length > 5 ? ", …" : ""}) are shared: they carry its headings and text into the design folder and its exports.`;
      return found;
    },
  );
}
