// SPDX-License-Identifier: MIT
// Saving one planning record, for whoever edits it. The save checks the record against
// its starting revision, verifies reviewed source selections against a fresh
// capture, records server-owned source and link baselines, and refuses a
// planning-integrity regression.
import { updateDecision } from "./decision-text.js";
import { renameInGates } from "./review-gate.js";
import { contentHash } from "./plan-entity.js";
import { renamedRecord } from "./plan-records.js";
import { storedDocument } from "./stored-document.js";
import { planningRecordsFor } from "./plan-entities.js";
import { sourceLinkedPlans } from "./source-linked.js";
import { hash } from "../shared/identity.js";
import {
  sourceContractsPath,
  sourceCatalogueSchema,
  type SourceSelection,
} from "../shared/source-contracts.js";
import { updateSourceBaselines } from "./source-baselines.js";
import {
  sourceExpectations,
  retainedSourceText,
  type SourceCatalogue,
} from "./source-contracts.js";
import {
  ArchitectureConflict,
  PlanRefused,
  rebaseWhenStale,
  withNativeDocuments,
  sourceRegistry,
  sourceRegistryPath,
  nativePlanPath,
} from "./import-merge.js";
import { headingRegistryPath } from "./headings.js";
import { recordsInUse } from "./planning-integrity.js";
import { documentsWith, prepareDesignSave } from "./prepare-design.js";
import {
  documentPathProblem,
  documentSchema,
  newLinkSourceFields,
  planItemSchema,
  planSchema,
  type PlanItem,
} from "./schema.js";
import { newRecordDocument, pageText } from "./plan-pages.js";
import { RequestError } from "../shared/request-error.js";
import { entryDigest } from "./plan-versions.js";
import {
  openVersion,
  planItemsIn,
  requireExpectedOpen,
  startVersionIn,
  versionEntry,
} from "./plan-versions-table.js";
import type { ArchitectureAccess } from "./access.js";
import * as architectureAccess from "./access.js";
import {
  readStoreDocument,
  saveStorePreparedCheckpoint,
  storeActiveRevisionId,
  storeDocumentReader,
  storeHasRevision,
  storeRecordSide,
  checkStoredDocuments,
  type ArchitectureStore,
  storeDocumentHashes,
  storeRevisionsById,
} from "./store.js";
import type { RecordSide } from "./record-changes.js";
import type { ArchitectureView } from "./view.js";

/** Which of a batch of record IDs (`R1`) a record of `side` has: one a
 * native record declares (the rows' counts), another record's, an ID a
 * conflict gave a record (`R1@…`), or one a conflict claims. Asked
 * together, then each by its ID. */
function takenIds(side: RecordSide) {
  const resident = new Set<string>();
  for (const e of side.resident.index.entities) {
    resident.add(e.id);
    if (e.conflictOf) resident.add(e.conflictOf);
  }
  for (const { id, conflictOf } of side.resident.renamed.values()) {
    resident.add(id);
    resident.add(conflictOf);
  }
  return (ids: readonly string[]) => {
    const counts = side.native.counts(ids);
    return (id: string) => counts.has(id) || resident.has("plan:" + id);
  };
}

/** The first free readable ID (R1, R2, …),
 * asked of the records a thousand IDs at a time. */
function firstFreeId(
  taken: (ids: readonly string[]) => (id: string) => boolean,
): string {
  for (let from = 1; ; from += 1000) {
    const ids = Array.from({ length: 1000 }, (_, i) => `R${from + i}`);
    const has = taken(ids);
    const free = ids.find((id) => !has(id));
    if (free) return free;
  }
}

function withoutId(raw: unknown) {
  const rest = { ...(raw as Record<string, unknown>) };
  delete rest.id;
  return rest;
}

/** A record as an earlier revision has it. */
function formerRecord(
  store: ArchitectureStore,
  revision: string,
  path: string,
  id: string,
  ordinal: number,
): PlanItem {
  const found = storeHasRevision(store, revision)
    ? planSchema
        .parse(JSON.parse(readStoreDocument(store, revision, path).text))
        .items.filter((item) => item.id === id)[ordinal]
    : undefined;
  if (!found)
    throw new RequestError(
      409,
      "What it was before is not kept any more. Nothing was changed.",
    );
  return found;
}
/** Whether one save alone made of `former`, as `backTo` has the record, what
 * `revision` has: a save looked up after its answer was lost can have another's
 * on top, which going back would take away. */
function isOneSave(
  store: ArchitectureStore,
  backTo: string,
  revision: string,
  path: string,
  id: string,
  ordinal: number,
  former: PlanItem,
  now: PlanItem | undefined,
): boolean {
  const texts = new Map<string | undefined, string>();
  const asIn = (revision: string) => {
    const hash = storeDocumentHashes(store, revision).get(path);
    let text = texts.get(hash);
    if (text === undefined) {
      const items = hash
        ? planSchema.parse(
            JSON.parse(readStoreDocument(store, revision, path).text),
          ).items
        : [];
      const named = (id: string) =>
        items.filter((item) => item.id === id)[ordinal];
      // Before that save it can have had another ID.
      text = JSON.stringify(named(id) ?? named(former.id)) ?? "";
      texts.set(hash, text);
    }
    return text;
  };
  const [first, last] = [former, now].map((item) => JSON.stringify(item) ?? "");
  // Its own way back leads there: that of another record does not.
  let isBefore = false;
  for (let at: string | null | undefined = revision; at !== backTo; ) {
    at = storeRevisionsById(store, [at])[0]?.parentId;
    if (!at) return false;
    const was = asIn(at);
    if (was === first) isBefore = true;
    else if (isBefore || was !== last) return false;
  }
  return isBefore;
}
function clear(item: PlanItem) {
  for (const key of Object.keys(item))
    delete (item as unknown as Record<string, unknown>)[key];
  return item;
}

export interface PlanEditTarget {
  document: string;
  originalId: string;
  itemIndex?: number | undefined;
  /** A graph connection depends on both records as the user saw them. */
  requireCurrent?: boolean;
  /** Takes the save of the given revision back: the record is put back as
   * this earlier revision has it, with what the server keeps in it, if it is
   * still as that save left it. */
  backTo?: string | undefined;
}

/** The design files that a record's `source:` links name, as they are now.
 * Only a save of a record with such links asks for them. */
export interface DesignSources {
  /** What was captured and shown before, while it is kept. */
  shown(snapshot: string): SourceCatalogue | undefined;
  capture(signal: AbortSignal, targets: string[]): Promise<SourceCatalogue>;
  hashOf(file: string): Promise<string>;
}
/** For who cannot read them: a record that needs them is refused. */
function unread(): never {
  throw new RequestError(
    400,
    "Links to components of the design files can only be saved in Studio.",
  );
}
const noSources: DesignSources = {
  shown: unread,
  capture: unread,
  hashOf: unread,
};

export type IntoVersion = { group?: string | undefined } & (
  | {
      /** The open one, as it was shown; null: none was open. */
      version: string | null;
    }
  /** A new one that begins with it, as none is open. Where one was opened
   * meanwhile it goes into that. */
  | { start: string }
);
export interface PlanItemSave {
  /** The revision the edit began from; "" before the first one. */
  revision: string;
  item: unknown;
  /** The new revision's name. */
  label: string;
  /** Who saves (`personInStudio` for a person at Studio's page). */
  source: string;
  /** The record edited; without it, a new one is added. */
  target?: PlanEditTarget | undefined;
  sources?: DesignSources;
  /** The version a new record goes into: in the same save, or nothing is
   * saved. */
  into?: IntoVersion | undefined;
}

export async function savePlanItem(
  architecture: ArchitectureAccess,
  {
    revision,
    item: raw,
    label,
    source,
    target,
    sources = noSources,
    into,
  }: PlanItemSave,
  signal: AbortSignal,
) {
  // A new record sent with an empty ID gets the first free readable one
  // (R1, R2, …), chosen inside the write so two saves cannot both take it.
  const fresh =
    !target && !!raw && typeof raw === "object" && "id" in raw && raw.id === "";
  const submitted: PlanItem = fresh
    ? { id: "", ...planItemSchema.omit({ id: true }).parse(withoutId(raw)) }
    : planItemSchema.parse(raw);
  // One spelling per document, refused before the transaction starts.
  const pathProblem = target && documentPathProblem(target.document);
  if (pathProblem) throw new RequestError(400, pathProblem);
  // A save that lost the race to another writer is prepared again on the
  // newer version; only a real conflict in this record is refused.
  return architectureAccess.write(architecture, signal, (owned) =>
    rebaseWhenStale(() => saveOnce(owned)),
  );
  async function saveOnce(owned: AbortSignal) {
    // A retry needs the submitted status and review fields, before any
    // server-owned changes made while preparing the previous attempt.
    const item = { ...submitted };
    const store = (await architectureAccess.open(architecture, true))!,
      headId = storeActiveRevisionId(store) ?? null;
    if (target?.requireCurrent && revision !== headId)
      throw new RequestError(
        409,
        "The design changed. Close this dialog and check the current design before trying again.",
      );
    // The head's records: the plan's from the rows while they are
    // current, the rest from its other documents (store.ts).
    const side = headId ? storeRecordSide(store, headId)?.side : undefined,
      head = side?.view ?? null;
    const taken = side ? takenIds(side) : () => () => false;
    // Chosen again on each attempt: a rebased save sees the newer head.
    if (fresh) item.id = firstFreeId(taken);
    // Read once when the edit began from the head (the usual case).
    const base = !revision
      ? null
      : revision === headId
        ? head
        : (storeRecordSide(store, revision)?.side.view ?? null);
    // A new record goes where the plan store would put it: `plan.json`, or
    // the last page of a paged plan (plan-pages.ts).
    const path =
        target?.document ??
        (head ? newRecordDocument(store, head.id) : nativePlanPath),
      originalId = target?.originalId ?? item.id;
    const logicalId = "plan:" + item.id;
    // A record has the ID, or conflicting definitions claim it.
    const existing = taken([item.id])(item.id);
    if (!target && existing)
      throw new ArchitectureConflict(
        `The record ID ${item.id} already exists. Open that record to edit it, or choose another ID for this new record.`,
      );
    if (target && item.id !== originalId) {
      const named = (id: string) => {
        const name = head?.entity(id)?.name;
        return name ? `“${name.slice(0, 120)}”` : "another record";
      };
      if (existing)
        throw new RequestError(
          409,
          `${item.id} is the ID of ${named(logicalId)} already. Choose another.`,
        );
      const inbound =
        head
          ?.edgesInto("plan:" + originalId)
          .filter((edge) => !edge.unresolved) ?? [];
      if (inbound.length)
        throw new RequestError(
          409,
          `It keeps its ID while others are connected with it by that: ${named(inbound[0]!.from)}${inbound.length > 1 ? ` and ${inbound.length - 1} more` : ""}. Take those connections off first.`,
        );
    }

    documentSchema.parse({ path, text: "" });
    if (path === sourceRegistryPath || path === headingRegistryPath)
      throw new RequestError(
        400,
        "The source registry cannot contain planning records",
      );
    if (revision && !base)
      throw new RequestError(404, "Architecture revision not found");
    const readPlan = (index: ArchitectureView | null) =>
      index?.documents.some((d) => d.path === path)
        ? planSchema.parse(
            JSON.parse(readStoreDocument(store, index.id, path).text),
          )
        : {
            schema: "pymtheg.plan/v1" as const,
            items: [] as import("./schema.js").PlanItem[],
          };
    const baseline = readPlan(base),
      current = readPlan(head);
    const originals = baseline.items
      .map((value, index) => ({ value, index }))
      .filter((entry) => entry.value.id === originalId);
    const candidates = current.items
      .map((value, index) => ({ value, index }))
      .filter((entry) => entry.value.id === originalId);
    if (originals.length > 1 && target?.itemIndex === undefined)
      throw new ArchitectureConflict(
        "Choose a particular conflicting definition before editing this ID.",
      );
    const ordinal =
      target?.itemIndex === undefined || originals.length === 0
        ? 0
        : originals.findIndex((entry) => entry.index === target.itemIndex);
    if (target?.itemIndex !== undefined && ordinal < 0)
      throw new ArchitectureConflict(
        "The selected definition is not in the starting revision.",
      );
    if (
      originals.length > 1 &&
      JSON.stringify(originals.map((e) => e.value)) !==
        JSON.stringify(candidates.map((e) => e.value))
    )
      throw new ArchitectureConflict(
        "These conflicting definitions changed. Review the current document before resolving their IDs.",
      );
    const before = originals[ordinal]?.value,
      now = candidates[ordinal]?.value;
    const position = candidates[ordinal]?.index ?? -1;
    const former =
      target?.backTo === undefined
        ? undefined
        : // Under the ID it had then, where that was another.
          formerRecord(store, target.backTo, path, item.id, ordinal);
    if (
      JSON.stringify(before) !== JSON.stringify(now) &&
      (former || JSON.stringify(now) !== JSON.stringify(item))
    )
      throw new ArchitectureConflict(
        "This planning record changed since your edit began. Review the current record before applying your changes.",
      );
    if (
      former &&
      !isOneSave(
        store,
        target!.backTo!,
        revision,
        path,
        originalId,
        ordinal,
        former,
        before,
      )
    )
      throw new ArchitectureConflict(
        "This planning record was changed elsewhere since. Going back would take that away too, so nothing was changed.",
      );
    // As it was: nothing of it is worked out anew.
    if (former) Object.assign(clear(item), former);
    if (item.id !== originalId && current.items.some((i) => i.id === item.id))
      throw new ArchitectureConflict(
        "That record ID is already in this document. Choose a unique ID.",
      );
    const sourceLinks = item.links.filter((link) =>
      link.target.startsWith("source:"),
    );
    const oldSourceTargets = new Set(
      now?.links
        .filter((link) => link.target.startsWith("source:"))
        .map((link) => link.target) ?? [],
    );
    const sourceTargets = sourceLinks.map((link) => link.target);
    // Put back, it keeps what was stored of its designs: they are not read,
    // so that what changed since is told still, and one that is gone is too.
    const newTargets = former
      ? []
      : sourceTargets.filter((target) => !oldSourceTargets.has(target));
    const retainedTargets = sourceTargets.filter((target) =>
      oldSourceTargets.has(target),
    );
    const explicitlyReviewed =
      !!item.sourceReviewSelection || !!item.sourceReviewSnapshot;
    const capturedTargets = explicitlyReviewed ? sourceTargets : newTargets;
    const selectionSnapshots = new Map(
      [item.sourceReviewSnapshot, item.sourceSelectionSnapshot]
        .filter((id): id is string => !!id)
        .map((id) => [id, sources.shown(id)]),
    );
    const captured = capturedTargets.length
      ? await sources.capture(owned, capturedTargets)
      : null;
    if (captured) {
      const available = new Map(captured.entries.map((e) => [e.id, e]));
      for (const target of capturedTargets)
        if (
          !available.has(target) ||
          available.get(target)!.modelStatus === "ambiguous"
        )
          throw new RequestError(
            409,
            `Source target ${target} is unavailable or ambiguous. Choose a current component for a new link or source review. Existing historical links can be kept without renewing their review.`,
          );
      const verifyChoice = (choice: SourceSelection, targets: string[]) => {
        const actual = sourceExpectations(captured, targets);
        if (
          targets.some((id) => !choice.targets.includes(id)) ||
          Object.keys(actual).length !==
            Object.keys(choice.expectations).length ||
          Object.entries(actual).some(
            ([id, expected]) =>
              choice.expectations[id] !== expected ||
              choice.textHashes[id] !== hash(available.get(id)!.source),
          )
        )
          throw new RequestError(
            409,
            "The selected component or a dependency changed. Refresh the source choices and inspect the current text before saving.",
          );
      };
      if (item.sourceReviewSelection)
        verifyChoice(
          item.sourceReviewSelection,
          sourceLinks.map((link) => link.target),
        );
      for (const target of newTargets)
        if (item.sourceSelections?.[target])
          verifyChoice(item.sourceSelections[target], [target]);
      for (const [snapshot, targets] of [
        [
          item.sourceReviewSelection ? undefined : item.sourceReviewSnapshot,
          sourceLinks.map((l) => l.target),
        ],
        [
          newTargets.every((target) => !!item.sourceSelections?.[target])
            ? undefined
            : item.sourceSelectionSnapshot,
          newTargets.filter((target) => !item.sourceSelections?.[target]),
        ],
      ] as const) {
        if (!snapshot) continue;
        const selected = selectionSnapshots.get(snapshot);
        const expected = selected ? sourceExpectations(selected, targets) : {};
        const actual = sourceExpectations(captured, targets);
        const displayed = new Map(
          selected?.entries.map((entry) => [entry.id, entry.source]) ?? [],
        );
        if (!selected)
          throw new RequestError(
            409,
            "These source choices expired. Refresh them to capture the selected components again; no source change is implied.",
          );
        if (
          targets.some((id) => !expected[id]) ||
          Object.keys(expected).length !== Object.keys(actual).length ||
          Object.entries(expected).some(
            ([id, value]) =>
              actual[id] !== value ||
              displayed.get(id) !== available.get(id)?.source,
          )
        )
          throw new RequestError(
            409,
            "Source changed since review. Refresh the source choices and review the displayed components before saving.",
          );
      }
    }
    let legacyCatalogue: SourceCatalogue | null = null;
    if (
      now &&
      retainedTargets.some((id) => !now.sourceRoots?.[id]) &&
      head?.documents.some((d) => d.path === sourceContractsPath)
    ) {
      try {
        legacyCatalogue = sourceCatalogueSchema.parse(
          JSON.parse(
            readStoreDocument(store, head.id, sourceContractsPath).text,
          ),
        );
      } catch {
        /* Preserve conservative recorded baselines if old metadata cannot be decoded. */
      }
    }
    if (
      !former &&
      (sourceTargets.length ||
        oldSourceTargets.size ||
        item.sourceRoots ||
        item.sourceExpectations ||
        item.sourceHashes)
    )
      Object.assign(
        item,
        updateSourceBaselines(
          now,
          sourceTargets,
          captured,
          legacyCatalogue,
          explicitlyReviewed,
        ),
      );
    delete item.sourceReviewSnapshot;
    for (const field of newLinkSourceFields) delete item[field];
    delete item.sourceReviewSelection;
    for (const link of item.links) {
      const unchanged = now?.links.some(
        (old) => old.kind === link.kind && old.target === link.target,
      );
      if (
        !former &&
        !unchanged &&
        link.target !== "plan:" + item.id &&
        !head?.entity(link.target) &&
        !captured?.entries.some((e) => e.id === link.target)
      )
        throw new RequestError(
          400,
          `The linked record ${link.target} is missing or ambiguous. Choose a current record ID; the draft was preserved.`,
        );
    }
    if (
      item.evidenceRevision &&
      !storeHasRevision(store, item.evidenceRevision)
    )
      throw new RequestError(
        400,
        "The evidence revision is not retained in this architecture. Choose an existing revision or leave it open.",
      );
    // Baselines are server-owned change markers, never reviews. Only the
    // explicit acknowledgement (a new linkReviewRevision) reviews links.
    const newlyReviewed =
      !former &&
      !!item.linkReviewRevision &&
      item.linkReviewRevision !== now?.linkReviewRevision;
    if (newlyReviewed && !storeHasRevision(store, item.linkReviewRevision!))
      throw new RequestError(
        409,
        "This link review names a revision this architecture does not have. Refresh the record and review the displayed linked targets again.",
      );
    // Links stay covered by an earlier review only while the record keeps one.
    const coveredBefore = new Set(
      (item.linkReviewRevision || item.originRevision) &&
      (now?.linkReviewRevision || now?.originRevision)
        ? now.links.map((link) => link.target)
        : [],
    );
    const previousTargets = new Set(now?.links.map((link) => link.target));
    const linkBaselines: Record<string, string> = former?.linkBaselines ?? {};
    if (!newlyReviewed && !former)
      for (const { target: linked } of item.links) {
        if (
          linked.startsWith("source:") ||
          linked === logicalId ||
          linkBaselines[linked]
        )
          continue;
        const kept = now?.linkBaselines?.[linked];
        if (kept) linkBaselines[linked] = kept;
        else if (coveredBefore.has(linked)) continue;
        // The base revision is used only when it contains the target, so a
        // later change can always be compared; never a silent gap.
        else if (base?.entity(linked)) linkBaselines[linked] = revision;
        else if (!revision && head) linkBaselines[linked] = head.id;
        else if (!previousTargets.has(linked))
          throw new RequestError(
            409,
            `The linked record ${linked} is not in the revision this edit started from. Refresh the record to see the current target, then save again.`,
          );
        else if (head) linkBaselines[linked] = head.id;
      }
    if (Object.keys(linkBaselines).length) item.linkBaselines = linkBaselines;
    else delete item.linkBaselines;
    // Renamed as by `renameFrom`: it says which ID it had, unless that is still
    // another's, whom this one gave way to.
    if (
      !former &&
      target &&
      now &&
      item.id !== originalId &&
      !current.items.some((i, at) => at !== position && i.id === originalId)
    )
      item.previousIds = renamedRecord(now, item.id).previousIds;
    if (!former) updateDecision(now, item, headId ?? "");
    if (position < 0) current.items.push(item);
    else current.items[position] = item;
    const read = head ? storeDocumentReader(store, head.id) : null;
    // The head's documents as the save takes them, each read only if the
    // save asks for its text: its hash and size are the head view's, so an
    // unchanged plan page is not read.
    const listed = new Map(head?.documents.map((d) => [d.path, d]));
    const stored = (at: string) =>
      storedDocument(
        at,
        listed.get(at)!.hash,
        listed.get(at)!.bytes,
        (p) => read!(p).text,
      );
    // A renamed record's review gates follow it in the same checkpoint, as
    // a rename over MCP or the CLI carries them.
    const documents = renameInGates(
      documentsWith(
        (head?.documents ?? []).map((d) => d.path),
        stored,
        { path, text: pageText(current, current.items) },
      ),
      target && item.id !== originalId
        ? [{ from: originalId, to: item.id }]
        : [],
    );
    if (captured) {
      const oldDocument = documents.find((d) => d.path === sourceContractsPath);
      const previous = oldDocument
        ? sourceCatalogueSchema.parse(JSON.parse(oldDocument.text))
        : null;
      const retained = {
        path: sourceContractsPath,
        text: retainedSourceText(
          previous,
          captured,
          capturedTargets,
          function* () {
            if (!head) return;
            for (const { record } of sourceLinkedPlans(
              store,
              head,
              planningRecordsFor(store, head),
            ))
              yield record;
          },
        ),
      };
      if (oldDocument)
        documents.splice(documents.indexOf(oldDocument), 1, retained);
      else documents.push(retained);
    }
    const imported = sourceRegistry(documents).sources.some((source) =>
      source.documents.some((d) => d.path === path),
    );
    const nativePaths = [
      ...(!imported ? [path] : []),
      ...(captured ? [sourceContractsPath] : []),
    ];
    const next = nativePaths.length
      ? withNativeDocuments(documents, nativePaths)
      : documents;
    // Prepared from views of the head and the next design (prepared-save.ts):
    // a first record is checked against an empty design, as later saves are
    // against their head.
    const prepared = prepareDesignSave(
      store,
      headId,
      (head?.documents ?? []).map((d) => stored(d.path)),
      next,
      owned,
    );
    const regression =
      prepared.save.regression ??
      (head ? recordsInUse(store, prepared.save.removed) : null);
    if (regression) throw new PlanRefused(regression);
    if (owned.aborted)
      throw new RequestError(409, "Architecture save cancelled");
    if (captured) {
      const files = new Map(
        captured.entries
          .filter((e) => Object.hasOwn(item.sourceExpectations ?? {}, e.id))
          .map((e) => [e.file, e.sourceHash]),
      );
      for (const [file, expected] of files) {
        if ((await sources.hashOf(file)) !== expected)
          throw new RequestError(
            409,
            "Source changed before the plan was saved. Refresh the source choices and review again.",
          );
        owned.throwIfAborted();
      }
    }
    // The head's documents were taken unread: each is checked before the
    // save writes, as reading it would (the folder write reads some later).
    if (headId) checkStoredDocuments(store, headId);
    /** Where it went: the version, and its entry there (`entryDigest`). */
    let place: { version: string; entry: string } | undefined;
    const saved = await saveStorePreparedCheckpoint(
      store,
      label,
      source,
      prepared.documents,
      prepared.save,
      headId,
      into
        ? {
            inTransaction: (db, recorded, checkpoint) => {
              const target = { db, recorded },
                entry = {
                  item: item.id,
                  group: into.group,
                  expectedEntry: null,
                };
              if (!("start" in into)) requireExpectedOpen(db, into.version);
              const version = openVersion(db)
                ? planItemsIn(target, [entry], () => [])
                : "start" in into
                  ? startVersionIn(
                      target,
                      { id: into.start, startedFrom: checkpoint },
                      [entry],
                      () => [],
                    )
                  : undefined;
              if (version)
                place = {
                  version: version.id,
                  entry: entryDigest(versionEntry(db, version.id, item.id)!),
                };
            },
          }
        : {},
      owned,
    );
    // The saved record's ID, assigned here when the record came without one,
    // the document it is in, and its ID in the saved revision (a conflict's
    // when another record claims the same ID), read from that document.
    const entity = storeRecordSide(store, saved.id)
      ?.side.view.inDocument(path)
      .entities.find((e) => e.id === logicalId || e.conflictOf === logicalId);
    return {
      id: saved.id,
      record: item.id,
      document: path,
      entity: entity?.id,
      contentHash: contentHash(item),
      place,
    };
  }
}
