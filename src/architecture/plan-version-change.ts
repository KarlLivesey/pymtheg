// SPDX-License-Identifier: MIT
/** Apply a version change in one transaction, with its record edits when present. */
import {
  nativePlanPath,
  staleAttempts,
  StaleRevision,
} from "./import-merge.js";
import { withStore } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import type { ArchitectureAccess } from "./access.js";
import type { PlanItem } from "./schema.js";
import { fileNameProblem } from "./design-text.js";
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
  entryDigest,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { readPlanAt, withPlan } from "./plan-snapshot.js";
import { buildScope } from "./plan-waits.js";
import { addedWaits, dependencyCycle } from "./plan-cycle.js";
import { decisionText } from "./decision-text.js";
import { progressContext, settledStatuses } from "./plan-progress.js";
import { endingKind } from "./plan-status.js";
import { bare } from "./plan-records-read.js";
import { prepareRecordCode } from "./code-links.js";
import { contentHash, planEntity, reviewHash } from "./plan-entity.js";
import { renameCodeLinksIn, writeCodeLinksIn } from "./store-records.js";
import {
  statusFrom,
  type PlanVersionStatus,
  type StatusPage,
} from "./plan-version-status.js";

type PlannedItem = PlanRecordInput & {
  group?: string | undefined;
  /** Full content hash from item detail, independent of version membership. */
  expectedHash?: string | undefined;
};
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
    /** The access the caller holds, so the write goes through its writer. */
    access?: ArchitectureAccess;
    /** Who saves, shown with the revision and told of on Home. */
    source: string;
    /** The version the caller showed as open: a change to the open version
     * is refused, changing nothing, when another version is open now. */
    expectedVersion?: string;
    /** Return a receipt for a single entry change alongside the normal page. */
    includeSavedEntry?: boolean;
    /** Also says what the entries of planned items are now (`entered`). */
    includeEntered?: boolean;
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
 * (none before the project has a plan), and the index they were read from,
 * brought up to date: the receipt is judged on the same. */
async function linksNow(input: ChangePlanVersionInput, items: string[]) {
  try {
    // Read as `planToChange` loaded it: the save loads the folder again
    // under the design lock and refuses a plan changed since.
    return await withPlan(
      { ...input, orEmpty: true, designLoaded: true },
      false,
      (_s, _p, code) => ({
        links: new Map(items.map((item) => [item, code.linksOf(item)])),
        synced: code.summary,
      }),
    );
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return { links: new Map<string, ItemLink[]>(), synced: null };
    throw error;
  }
}

/** The record field each change input writes. */
const writes: Partial<Record<keyof PlanRecordInput, keyof PlanItem>> = {
  title: "title",
  note: "detail",
  kind: "kind",
  acceptance: "acceptance",
  functionDesign: "functionDesign",
  owner: "owner",
  parent: "parent",
  requires: "requires",
  location: "location",
  status: "status",
  connections: "links",
  disconnect: "links",
  tickets: "tickets",
  dropTickets: "tickets",
};
/** First definition of each requested ID, in one pass over the loaded pages. */
function selectedRecords(
  records: readonly PlanItem[],
  ids: ReadonlySet<string>,
) {
  const found = new Map<string, PlanItem>();
  for (const record of records) {
    if (ids.has(record.id) && !found.has(record.id))
      found.set(record.id, record);
    if (found.size === ids.size) break;
  }
  return found;
}

/** Check only the submitted records. An unrelated edit can be rebased. */
function checkRecords(
  items: readonly PlannedItem[],
  read: (id: string) => PlanItem | undefined,
) {
  for (const input of items) {
    const item = input.item;
    const record = read(item);
    const currentHash = record ? contentHash(record) : null;
    if (input.expectedHash === currentHash) continue;
    const attemptedFields = Object.keys(writes).filter(
      (key) => input[key as keyof PlanRecordInput] !== undefined,
    );
    throw new PlanVersionError(
      "record-conflict",
      `${item} ${record ? "changed since it was read" : "no longer exists"}. Nothing was saved. Read the record again before retrying.`,
      [item],
      { item, currentHash, attemptedFields },
    );
  }
}

/** The fields a change writes, as they stand in `plan` before it (an absent
 * record is null). Another writer changing one of them is a real conflict;
 * a change to any other field or record is not. */
const touchedRecords = (
  plan: ReadonlyMap<string, PlanItem>,
  items: readonly PlanRecordInput[],
) =>
  items.map((input) => {
    const record = plan.get(input.item);
    if (!record) return null;
    // A concurrent wording edit must not inherit a pending acceptance.
    const settling =
      input.status &&
      settledStatuses.has(input.status) &&
      (input.kind ?? record.kind) === "decision";
    const fields = Object.entries(writes)
      .filter(([key]) => input[key as keyof PlanRecordInput] !== undefined)
      .map(([, field]) => record[field] ?? null);
    return settling ? [record.kind, decisionText(record), ...fields] : fields;
  });

/** Compare the submitted record fields with the actual values committed,
 * after normalisation and any retry. Both connection operations edit links. */
function recordChanges(
  ids: ReadonlySet<string>,
  previous: ReadonlyMap<string, PlanItem>,
  after: readonly PlanItem[],
  inputs: readonly PlanRecordInput[],
) {
  const fields = new Map<string, Set<string>>();
  for (const input of inputs) {
    if (!ids.has(input.item)) continue;
    const keys = fields.get(input.item) ?? new Set<string>();
    for (const key of Object.keys(writes))
      if (input[key as keyof PlanRecordInput] !== undefined)
        keys.add(
          { disconnect: "connections", dropTickets: "tickets" }[key] ?? key,
        );
    fields.set(input.item, keys);
  }
  const committed = selectedRecords(after, ids);
  return [...fields].map(([item, keys]) => {
    const old = previous.get(item);
    const saved = committed.get(item);
    if (old && saved && old.status !== saved.status) keys.add("status");
    const changed = [...keys].filter((key) => {
      const field = writes[key as keyof PlanRecordInput]!;
      return JSON.stringify(old?.[field]) !== JSON.stringify(saved?.[field]);
    });
    return { item, created: !old && !!saved, changed };
  });
}

export type PlanVersionResult = PlanVersionStatus & {
  checkpoint: string | null;
  savedEntry?: ReturnType<typeof table.setEntryState>["savedEntry"];
  /** Each planned item's entry as this save made it (`entryDigest`): read in
   * its transaction, so nobody else's change is in it. */
  entered?: Record<string, string>;
  recordChanges?: ReturnType<typeof recordChanges>;
  dependencyCycle?: ReturnType<typeof dependencyCycle>;
};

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
export async function applyPlanVersionChange(
  input: ChangePlanVersionInput,
): Promise<PlanVersionResult> {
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
  const ids = new Set(items.map((i) => i.item));
  const guarded = items.filter((i) => i.expectedHash !== undefined);
  // The code links of planned items (`code`), checked before the save and
  // written in its transaction.
  let coded: { key: string; value: Record<string, unknown> }[] = [];
  let entered: Record<string, string> | undefined;
  const writeCode = (target: table.VersionTarget) => {
    writeCodeLinksIn(
      target.db,
      target.recorded,
      coded.map((c) => ({ ...c, onlyIfAbsent: true })),
    );
    const version = input.includeEntered && table.openVersion(target.db)?.id;
    if (version)
      entered = Object.fromEntries(
        items.map(({ item }) => [
          item,
          entryDigest(table.versionEntry(target.db, version, bare(item))!),
        ]),
      );
  };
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
    const previous = selectedRecords(snapshot.plan.items, ids);
    checkRecords(guarded, (id) => previous.get(id) ?? imported.get(id)?.item);
    const touched = touchedRecords(previous, items);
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
      const { links, synced } = await linksNow(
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
          (db, recorded, saved, parent) => {
            // A document edit may have rebased onto another checkpoint.
            // Roll that save back and recheck all guards on its new base.
            if (guarded.length && (parent ?? "") !== snapshot.revision)
              throw new StaleRevision(
                "The plan changed while preparing the edit.",
              );
            if (action.action === "plan")
              table.requireExpectedOpen(db, input.expectedVersion);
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
      // Judge new waits with the same progress and revision as the receipt.
      const edges = input.itemIds ? addedWaits(items, previous) : [];
      return withPlan(
        {
          ...input,
          ...(synced ? { synced } : {}),
          orEmpty: true,
          designLoaded: true,
        },
        false,
        (store, plan, code) => {
          const scope =
            edges.length && plan.revision === checkpoint
              ? buildScope()
              : undefined;
          const status = statusFrom(
            store,
            plan,
            code,
            { ...input, version: changed!.id },
            scope?.collect,
          );
          return {
            ...status,
            checkpoint,
            ...(entered ? { entered } : {}),
            ...(input.itemIds
              ? {
                  recordChanges: recordChanges(
                    input.itemIds,
                    previous,
                    next,
                    items,
                  ),
                }
              : {}),
            ...(scope && status.version?.status === "open"
              ? { dependencyCycle: dependencyCycle(plan, scope, edges) }
              : {}),
          };
        },
      );
    }
    break;
  }
  const checkpoint: string | null = null;
  // A version can start before the project has its first record.
  const orEmpty = input.action === "start";
  return withPlan({ ...input, orEmpty }, true, (store, snapshot, code) => {
    // Even a no-op record edit can write membership or code links.
    // Check the head under the write lock, after any graph sync.
    if (guarded.length)
      readPlanAt(store, (head) =>
        checkRecords(guarded, (id) => head.records.record(id)),
      );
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
      table.requireExpectedOpen(store.db, input.expectedVersion);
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
      case "select": {
        const { version, savedEntry } = table.setEntryState(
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
        return readPlanAt(store, (head) => ({
          ...statusFrom(store, head, code, { ...input, version: version.id }),
          checkpoint,
          ...(input.includeSavedEntry ? { savedEntry } : {}),
        }));
      }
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
          (item) => {
            const facts = snapshot.records.progressFacts(item);
            return facts && endingKind(facts.kind) ? facts.status : undefined;
          },
        );
        break;
      }
    }
    return {
      ...statusFrom(store, snapshot, code, { ...input, version: changed.id }),
      checkpoint,
      ...(entered ? { entered } : {}),
    };
  });
}
