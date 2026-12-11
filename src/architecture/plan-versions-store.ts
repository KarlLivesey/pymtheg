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
import {
  nativePlanPath,
  sourceRegistry,
  sourceRegistryPath,
  staleAttempts,
} from "./import-merge.js";
import { localPaths } from "./design-local.js";
import {
  privateConflictsAt,
  projectRoot,
  withStore,
} from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import type { StudioService } from "../studio/service.js";
import type { PlanItem } from "./schema.js";
import { fileNameProblem } from "./design-text.js";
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
import {
  planToChange,
  saveRecords,
  type ImportedRecord,
} from "./plan-record-checkpoint.js";
import {
  planRecords,
  renamedRecord,
  type PlanRecordInput,
} from "./plan-records.js";
import {
  PlanVersionError,
  staleConflict,
  type ItemLink,
  type PlanVersion,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { readPlanAt, readPlanDocument, withPlan } from "./plan-snapshot.js";
import { progressContext } from "./plan-progress.js";
import { bare } from "./plan-records-read.js";
import type { DatabaseSync as Database } from "node:sqlite";
import { prepareRecordCode } from "./code-links.js";
import { contentHash, planEntity, reviewHash } from "./plan-entity.js";
import { renameCodeLinksIn, writeCodeLinksIn } from "./store-records.js";
import {
  statusFrom,
  type PlanVersionStatus,
  type StatusPage,
} from "./plan-version-status.js";

export {
  planToChange,
  saveRecords,
  type ImportedRecord,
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
  type AtPathAnswer,
  type CodeAtAnswer,
  type PlannedRow,
  type PlanPageInput,
} from "./plan-version-pages.js";

export {
  statusFrom,
  type MissingCode,
  type PlanVersionItem,
  type PlanVersionStatus,
  type ProgressCounts,
  type StatusPage,
} from "./plan-version-status.js";

export {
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

export type PlanVersionStatusInput = CodeLinkOptions & StatusPage;
/** A version's items with their state now, and progress per version and group. */
export async function planVersionStatus(
  input: PlanVersionStatusInput = {},
): Promise<PlanVersionStatus> {
  return withPlan({ ...input, orEmpty: true }, false, (store, snapshot, code) =>
    statusFrom(store, snapshot, code, input),
  );
}

type PlannedItem = PlanRecordInput & { group?: string | undefined };
export type PlanVersionChange =
  | {
      action: "start";
      id: string;
      title?: string;
      note?: string;
      /** Records to plan into the new version. */
      items?: PlannedItem[];
      /** A design document whose headings are planned as records too
       * (plan-from-document.ts). */
      fromDocument?: string;
      /** The revision the document was read at: one changed since then is
       * refused, as a document edit begun from it would be. */
      fromDocumentRevision?: string;
    }
  | {
      action: "plan";
      /** Records to plan; new ones (with a title) are created, and a note
       * or connections given here are written to the record. */
      items: (PlannedItem & ShownEntry)[];
      /** A design document whose headings are planned as records too
       * (plan-from-document.ts). */
      fromDocument?: string;
      /** The revision the document was read at: one changed since then is
       * refused, as a document edit begun from it would be. */
      fromDocumentRevision?: string;
    }
  | {
      /** `disable` switches an optional entry off for this version (shown,
       * not counted, never blocking finish); `select` plans it again. */
      action: "drop" | "carry" | "replan" | "disable" | "select";
      item: string;
      reason?: string;
      /** The entry as the caller showed it (`PlanVersionItem.entry`): the
       * change is refused, changing nothing, when the entry changed since. */
      expectedEntry?: string;
    }
  | {
      action: "finish";
      next: { id: string; title?: string; note?: string };
      /** Carry into `next`, or drop, every item neither built, dropped nor
       * carried (with `reason`), in the same change. */
      rest?: "carry" | "drop";
      reason?: string;
      /** The version's entries as the caller showed them
       * (`entriesDigest`): refused, changing nothing, when any changed. */
      expectedEntries?: string;
    };
export type ChangePlanVersionInput = CodeLinkOptions &
  PlanVersionChange & {
    /** Studio passes its own service so the write goes through its writer. */
    studio?: StudioService;
    /** Who made the change, shown with the revision (default: Studio). */
    source?: string;
    /** The version the caller showed as open: a change to the open version
     * is refused, changing nothing, when another version is open now. */
    expectedVersion?: string;
  } & Omit<StatusPage, "version">;

/** A planned item's entry as the caller showed it (`PlanVersionItem.entry`),
 * or null when it was not in the version. */
type ShownEntry = { expectedEntry?: string | null | undefined };
const entryInput = (
  i: { item: string; group?: string | undefined } & ShownEntry,
) => ({
  item: i.item,
  group: i.group,
  ...(i.expectedEntry !== undefined ? { expectedEntry: i.expectedEntry } : {}),
});

/** Each item's code links now, for the baselines of items a change plans
 * (none before the project has a plan). */
async function linksNow(input: ChangePlanVersionInput, items: string[]) {
  try {
    // Read as `planToChange` loaded it: the save loads the folder again
    // under the design lock and refuses a plan changed since.
    return await withPlan(
      { ...input, orEmpty: true, designLoaded: true },
      false,
      (_s, _p, code) =>
        new Map(items.map((item) => [item, code.linksOf(item)])),
    );
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return new Map<string, ItemLink[]>();
    throw error;
  }
}

/** The record field each change input writes. */
const writes: Partial<Record<keyof PlanRecordInput, keyof PlanItem>> = {
  title: "title",
  note: "detail",
  kind: "kind",
  acceptance: "acceptance",
  owner: "owner",
  parent: "parent",
  requires: "requires",
  location: "location",
  status: "status",
  connections: "links",
  disconnect: "links",
};
/** The fields a change writes, as they stand in `plan` before it (an absent
 * record is null). Another writer changing one of them is a real conflict;
 * a change to any other field or record is not. */
const touchedRecords = (
  plan: readonly PlanItem[],
  items: readonly PlanRecordInput[],
) =>
  items.map((input) => {
    const record = plan.find((r) => r.id === input.item);
    if (!record) return null;
    return Object.entries(writes)
      .filter(([key]) => input[key as keyof PlanRecordInput] !== undefined)
      .map(([, field]) => record[field] ?? null);
  });

/** Whether a change left the plan's records as they were: the same
 * records in the same order, a record it did not edit being the object the
 * plan was read as (`planRecords` copies only what it edits). */
const sameRecords = (next: readonly PlanItem[], read: readonly PlanItem[]) =>
  next.length === read.length &&
  next.every(
    (item, i) =>
      item === read[i] || JSON.stringify(item) === JSON.stringify(read[i]),
  );

/** The checkpoint name for records planned into a version: the version and
 * how many records, never the records themselves (a checkpoint name has at
 * most 160 characters). */
async function recordsLabel(
  input: ChangePlanVersionInput,
  root: string,
  count: number,
) {
  const version =
    input.action === "start"
      ? input.id
      : await withStore(
          root,
          false,
          input.writer,
          (store) => (store ? table.openVersion(store.db)?.id : undefined),
          false,
          // As `planToChange` loaded it (see linksNow).
          true,
        );
  const name = !version
    ? "(none open)"
    : version.length > 60
      ? version.slice(0, 59) + "…"
      : version;
  return `Plan version ${name}: ${count} record${count === 1 ? "" : "s"}`;
}

/** Refuses a change made for `expected` when it is no longer the open
 * version (another client finished it, say); read inside the change's write. */
function requireExpectedOpen(db: Database, expected: string | undefined) {
  if (expected === undefined) return;
  const open = table.openVersion(db)?.id;
  if (open !== expected)
    throw new PlanVersionError(
      "version-changed",
      `Version ${expected} is no longer the open version${open ? ` (${open} is)` : ""}; nothing was changed. Read the versions again and retry.`,
    );
}

/** Most code selectors one plan change links. */
const codeLimit = 200;

/** The code links planned items ask for (`code`), checked as single adds
 * are, each against its record as this change leaves it. Refused, saving
 * nothing, when any selector cannot be linked. */
async function recordCode(
  input: CodeLinkOptions,
  root: string,
  next: readonly PlanItem[],
  items: readonly { item: string; code?: string[] | undefined }[],
  imported: ReadonlyMap<string, ImportedRecord> = new Map(),
  /** A record's position in the whole plan when `next` is part of it. */
  positionOf: (index: number) => number = (index) => index,
) {
  const pairs = items.flatMap((i) => {
    if (!i.code) return [];
    const position = next.findIndex((r) => r.id === i.item);
    // A record an imported document defines is linked where it is.
    const there = position < 0 ? imported.get(i.item) : undefined;
    const record =
      position >= 0
        ? planEntity(next[position]!, nativePlanPath, positionOf(position))
        : there && planEntity(there.item, there.document, there.position);
    return record ? i.code.map((selector) => ({ record, selector })) : [];
  });
  if (pairs.length > codeLimit)
    throw new PlanVersionError(
      "invalid-input",
      `One change links at most ${codeLimit} code selectors; split it.`,
    );
  const { ready, refused } = await prepareRecordCode(root, pairs, input);
  if (refused.length)
    throw new PlanVersionError(
      "code-refused",
      `Code could not be linked, so nothing was saved: ${refused
        .slice(0, 10)
        .map((r) => `${bare(r.record)} ${r.selector}: ${r.message}`)
        .join(" ")}`,
      [...new Set(refused.map((r) => bare(r.record)))],
    );
  return ready;
}

/** Applies one change (`applyPlanVersionChange`); the reply also names
 * any path the shared design and a private source both hold
 * (design-local.ts), which the change kept shared. */
export async function changePlanVersion(input: ChangePlanVersionInput): Promise<
  PlanVersionStatus & {
    checkpoint: string | null;
    privateConflicts?: string[];
    fromDocument?: DocumentRecords;
  }
> {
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

/** Moves a renamed record's version entries and code links to its new ID;
 * a link that had reviewed the record keeps that review under the new ID. */
function renameStored(
  target: table.VersionTarget,
  items: readonly PlanItem[],
  from: string,
  to: string,
) {
  table.renameItemIn(target, from, to);
  const old = items.find((i) => i.id === from);
  const before = old && [reviewHash(old), contentHash(old)];
  renameCodeLinksIn(target.db, target.recorded, from, to, (hash) =>
    old && before!.includes(String(hash))
      ? reviewHash(renamedRecord(old, to))
      : hash,
  );
}

/** Applies one change and returns the status of the version changed (or
 * started). A change that edits records saves them and the version change
 * as one checkpoint transaction, so a refused or interrupted change saves
 * nothing; any other change is one table transaction. */
async function applyPlanVersionChange(
  input: ChangePlanVersionInput,
): Promise<PlanVersionStatus & { checkpoint: string | null }> {
  // A new version names a design folder: refused before any transaction.
  const newId =
    input.action === "start"
      ? input.id
      : input.action === "finish"
        ? input.next.id
        : undefined;
  const nameProblem =
    newId !== undefined && fileNameProblem(newId, "The version name");
  if (nameProblem) throw new PlanVersionError("invalid-input", nameProblem);
  const items =
    input.action === "start" || input.action === "plan"
      ? (input.items ?? []).map((i) => ({ ...i, item: bare(i.item) }))
      : [];
  // The code links of planned items (`code`), checked before the save and
  // written in its transaction.
  let coded: { key: string; value: Record<string, unknown> }[] = [];
  const writeCode = (target: table.VersionTarget) =>
    writeCodeLinksIn(
      target.db,
      target.recorded,
      coded.map((c) => ({ ...c, onlyIfAbsent: true })),
    );
  // Another writer's save between reading the plan and saving it is
  // rebased: the change is made again on the newer plan, unless a field it
  // writes changed meanwhile (a real conflict, refused).
  for (
    let attempt = 1, first: ReturnType<typeof touchedRecords> | undefined;
    items.length && (input.action === "start" || input.action === "plan");
    attempt++
  ) {
    const { root, snapshot, elsewhere, imported } = await planToChange(
      input,
      items.flatMap((i) => [
        i.item,
        ...(i.connections ?? []).map((c) => c.to),
        ...(typeof i.parent === "string" ? [i.parent] : []),
        ...(i.renameFrom ? [i.renameFrom] : []),
      ]),
      { renamed: items.flatMap((i) => (i.renameFrom ? [i.renameFrom] : [])) },
    );
    const touched = touchedRecords(snapshot.plan.items, items);
    if (first && JSON.stringify(touched) !== JSON.stringify(first))
      throw new PlanVersionError(
        "conflict",
        "Another change edited the same fields of these records while they were prepared; nothing was saved. Read the records again and retry.",
      );
    first ??= touched;
    // Refuses an unknown record with no title before anything is written.
    const next = planRecords(
      snapshot.plan.items,
      items,
      snapshot.revision,
      (id) => elsewhere.get(id) ?? [],
      snapshot.parentsOutside && snapshot.positionOf
        ? {
            parentsOutside: snapshot.parentsOutside,
            positionOf: snapshot.positionOf,
          }
        : undefined,
    );
    coded = await recordCode(
      input,
      root,
      next,
      items,
      imported,
      snapshot.positionOf,
    );
    if (!sameRecords(next, snapshot.plan.items)) {
      const links = await linksNow(
        input,
        items.map((i) => i.item),
      );
      const linksOf = (item: string) => links.get(item) ?? [];
      const entries = items.map(entryInput);
      const action = input;
      let changed: PlanVersion | undefined;
      let checkpoint: string;
      try {
        checkpoint = await saveRecords(
          input,
          root,
          snapshot,
          next,
          await recordsLabel(input, root, items.length),
          (db, recorded, saved) => {
            if (action.action === "plan")
              requireExpectedOpen(db, input.expectedVersion);
            const target = { db, recorded };
            // A record renamed (plan-from-document.ts) keeps its version
            // entries and code links, under its new ID.
            for (const item of items)
              if (item.renameFrom)
                renameStored(
                  target,
                  snapshot.plan.items,
                  bare(item.renameFrom),
                  item.item,
                );
            changed =
              action.action === "start"
                ? table.startVersionIn(
                    target,
                    { ...action, startedFrom: saved },
                    entries,
                    linksOf,
                  )
                : table.planItemsIn(target, entries, linksOf);
            writeCode(target);
          },
          items.flatMap((i) =>
            i.renameFrom ? [{ from: bare(i.renameFrom), to: i.item }] : [],
          ),
        );
      } catch (error) {
        if (staleConflict(error) && attempt < staleAttempts) continue;
        throw error;
      }
      // The save has just loaded and written the folder under the lock.
      return {
        ...(await planVersionStatus({
          ...input,
          version: changed!.id,
          designLoaded: true,
        })),
        checkpoint,
      };
    }
    break;
  }
  const checkpoint: string | null = null;
  // A version can start before the project has its first record.
  const orEmpty = input.action === "start";
  return withPlan({ ...input, orEmpty }, true, (store, snapshot, code) => {
    const unknown = items
      .filter((i) => !snapshot.records.record(i.item))
      .map((i) => i.item);
    if (unknown.length)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${unknown.join(", ")}. Give a title to create it.`,
        unknown,
      );
    if (input.action !== "start")
      requireExpectedOpen(store.db, input.expectedVersion);
    const entries = items.map(entryInput);
    let changed: PlanVersion;
    switch (input.action) {
      case "start":
        changed = table.startVersion(
          store,
          { ...input, startedFrom: snapshot.revision },
          entries,
          code.linksOf,
          writeCode,
        );
        break;
      case "plan":
        changed = table.planItems(store, entries, code.linksOf, writeCode);
        break;
      case "drop":
      case "carry":
      case "replan":
      case "disable":
      case "select":
        changed = table.setEntryState(
          store,
          bare(input.item),
          (
            {
              drop: "dropped",
              carry: "carried",
              replan: "planned",
              disable: "disabled",
              select: "planned",
            } as const
          )[input.action],
          input.reason,
          input.expectedEntry,
        );
        break;
      case "finish": {
        // What a finish records as built is kept for good: it is read only
        // from a graph current for every file, and no entry it records as
        // built may have a link the graph could not verify. Failed files
        // elsewhere in the project do not stop it.
        if (code.summary?.staleFiles.length)
          throw new PlanVersionError(
            "graph-not-current",
            "Files changed since the code was last indexed, so finish cannot tell what is built; nothing was changed. Index the code, then finish again.",
            code.summary.staleFiles.slice(0, 20),
          );
        const failed = new Set(
          code.summary?.failedFiles.map((file) => file.path) ?? [],
        );
        changed = table.finishVersion(
          store,
          code.linksOf,
          (version) =>
            progressContext(snapshot.records, code.linksOf, (item) =>
              table.versionEntry(store.db, version, item),
            ),
          {
            ...input.next,
            startedFrom: snapshot.revision,
          },
          (link) => link.state === "unverifiable" || failed.has(link.path),
          input.expectedEntries,
          input.rest
            ? {
                state: input.rest === "carry" ? "carried" : "dropped",
                ...(input.reason ? { reason: input.reason } : {}),
              }
            : undefined,
        );
        break;
      }
    }
    return {
      ...statusFrom(store, snapshot, code, { ...input, version: changed.id }),
      checkpoint,
    };
  });
}
