// SPDX-License-Identifier: MIT
// Architecture edits, from any surface: branch reviews and their withdrawal,
// edited documents and named versions, each checked against the current head.
import { personInStudio } from "./recent-saves.js";
import { hash } from "../shared/identity.js";
import { architectureLimits } from "./limits.js";
import { sourceContractsPath } from "../shared/source-contracts.js";
import {
  ArchitectureConflict,
  DocumentChanged,
  DocumentRemoved,
  withNativeDocuments,
  sourceRegistry,
  sourceRegistryPath,
  nativePlanPath,
} from "./import-merge.js";
import { headingRegistryPath } from "./headings.js";
import { parseGate, reviewGateFolder } from "./review-gate.js";
import {
  planningIntegrityRegression,
  recordsInUse,
  removedRecordsInUse,
} from "./planning-integrity.js";
import {
  documentsWith,
  prepareDesign,
  prepareDesignSave,
} from "./prepare-design.js";
import {
  documentPathProblem,
  planSchema,
  type ArchitectureDocument,
} from "./schema.js";
import { RequestError } from "../shared/request-error.js";
import { restoredLabel } from "./branches.js";
import { restoredDesign } from "./restored-design.js";
import type { ArchitectureAccess } from "./access.js";
import * as architectureAccess from "./access.js";
import {
  type ArchitectureStore,
  readStoreDocument,
  storeDocumentReader,
  storeStoredDocuments,
  checkStoredDocuments,
  readStoreIndexAsync,
  readStoreIndexKeptAsync,
  reviewStoreBranch,
  storeBranchOf,
  saveStoreCheckpoint,
  saveStorePreparedCheckpoint,
  storeActiveRevisionId,
  storeDocumentHashes,
  storeCheckpointsStartingWith,
  storeRevisionsById,
  withdrawStoreBranchReview,
} from "./store.js";
import type { CheckpointOptions } from "./store-content.js";

export async function reviewArchitectureBranch(
  architecture: ArchitectureAccess,
  tip: string,
  active: string,
  signal: AbortSignal,
  metadata: { reviewer?: string; reason?: string } = {},
) {
  return architectureAccess.write(architecture, signal, async () => {
    const store = (await architectureAccess.open(architecture, true))!;
    return reviewStoreBranch(store, tip, active, metadata, signal);
  });
}
export async function withdrawArchitectureReview(
  architecture: ArchitectureAccess,
  id: string,
  active: string,
  signal: AbortSignal,
  metadata: { reviewer?: string; reason?: string } = {},
) {
  return architectureAccess.write(architecture, signal, async () => {
    const store = (await architectureAccess.open(architecture, true))!;
    return withdrawStoreBranchReview(store, id, active, metadata, signal);
  });
}
/** The documents a save also changes, given every document it saves (a
 * record rename renames the review gates' targets). */
export type RelatedEdit = (
  documents: ArchitectureDocument[],
) => ArchitectureDocument[];
export async function editArchitectureDocument(
  architecture: ArchitectureAccess | ArchitectureStore,
  revision: string,
  path: string,
  text: string,
  label: string,
  signal: AbortSignal,
  createOnly: boolean,
  /** A write that belongs to this save, made in its transaction. */
  inTransaction: CheckpointOptions["inTransaction"],
  /** Who made the change, shown with the revision. */
  source: string,
  /** Other documents this edit changes in the same checkpoint. */
  related?: RelatedEdit,
) {
  const problem = documentPathProblem(path);
  if (problem) throw new RequestError(400, problem);
  // Said plainly before anything is prepared: the document schema would
  // otherwise refuse it with its own field message.
  const bytes = Buffer.byteLength(text);
  if (bytes > architectureLimits.documentBytes)
    throw new RequestError(
      413,
      `This change would make ${path} ${(bytes / 2 ** 20).toFixed(1)} MiB; a design document holds at most ${architectureLimits.documentBytes / 2 ** 20} MiB${path === nativePlanPath ? ", and the plan keeps all its records in one document" : ""}. Nothing was saved.`,
    );
  // A preview supplies its own isolated store. Only the actual save
  // acquires the project design lock and writes the shared folder.
  if ("db" in architecture) return save(architecture, signal);
  return architectureAccess.write(architecture, signal, async (owned) =>
    save((await architectureAccess.open(architecture, true))!, owned),
  );

  async function save(store: ArchitectureStore, owned: AbortSignal) {
    const active = storeActiveRevisionId(store);
    // A store with no revision yet takes its first document from none ("").
    const first = !revision && !active;
    // The documents' content hashes, read without indexing the design: the
    // save is indexed and checked in the architecture worker
    // (prepared-save.ts), and only what it writes comes back.
    const atRevision = !first
      ? storeDocumentHashes(store, revision)
      : undefined;
    if (!atRevision?.size && !first)
      throw new RequestError(404, "Architecture revision not found");
    const head = first
      ? null
      : {
          id: active!,
          // Read once when the edit began from the head (the usual case).
          hashes:
            revision === active ? atRevision! : storeDocumentHashes(store),
        };
    const headPaths = [...(head?.hashes.keys() ?? [])];
    if (createOnly && head?.hashes.has(path))
      throw new ArchitectureConflict(
        "A document already exists at this path. Choose a new path; the existing document was preserved.",
      );
    const before = atRevision?.get(path);
    const now = head?.hashes.get(path);
    if (before !== now && now !== hash(text))
      throw now
        ? new DocumentChanged(
            "This document changed since your edit began. Your draft is preserved. Review the current document before applying your changes.",
          )
        : new DocumentRemoved(
            "This draft's document is absent from the current architecture. Your text is preserved. Restore it as a new document, or review the deletion before applying it.",
          );
    const read = head ? storeDocumentReader(store, head.id) : null;
    if (
      path === sourceRegistryPath ||
      path === headingRegistryPath ||
      path === sourceContractsPath
    )
      throw new RequestError(
        400,
        "Source ownership is managed by imports; this registry cannot be edited as a document.",
      );
    // A review gate (review-gate.ts) is saved only in its own shape: a
    // hand edit cannot leave one that its status could not read.
    if (path.startsWith(reviewGateFolder) && path.endsWith(".json"))
      try {
        parseGate(path, text);
      } catch (error) {
        throw new RequestError(400, (error as Error).message);
      }
    let storedPlan = false;
    if (now) {
      try {
        storedPlan =
          (
            JSON.parse(read!(path).text.replace(/^\uFEFF/, "")) as {
              schema?: unknown;
            }
          ).schema === "pymtheg.plan/v1";
      } catch {
        /* An ordinary text document may not be JSON. */
      }
    }
    if (path === nativePlanPath || storedPlan) {
      try {
        planSchema.parse(JSON.parse(text));
      } catch {
        throw new RequestError(
          400,
          "Planning JSON is invalid. Use the planning form, or correct the JSON before saving; the current plan was preserved.",
        );
      }
    }
    // The head's documents as the save takes them: each text read only if
    // the save asks for it, and not kept (an unchanged plan page is not
    // read); the edited one's own checks above read it whole.
    const stored = new Map(
      (head ? (storeStoredDocuments(store, head.id) ?? []) : []).map((d) => [
        d.path,
        d,
      ]),
    );
    const listed = (path: string) => stored.get(path) ?? read!(path);
    const edited = documentsWith(headPaths, listed, {
      path,
      text,
    });
    const documents = related ? related(edited) : edited;
    const registry = sourceRegistry(documents),
      imported = registry.sources.some((s) =>
        s.documents.some((d) => d.path === path),
      );
    const nextDocuments =
      imported || now === hash(text)
        ? documents
        : withNativeDocuments(documents, [path]);
    const prepared = prepareDesignSave(
      store,
      head?.id ?? null,
      headPaths.map(listed),
      nextDocuments,
      owned,
    );
    if (prepared.save.regression)
      throw new ArchitectureConflict(prepared.save.regression);
    if (owned.aborted)
      throw new RequestError(409, "Architecture save cancelled");
    // The head's documents were taken unread: each is checked before the
    // save writes, as reading it would.
    if (head) checkStoredDocuments(store, head.id);
    return saveStorePreparedCheckpoint(
      store,
      label,
      source,
      prepared.documents,
      prepared.save,
      head?.id ?? null,
      {
        // Records the edit deletes are checked after the caller's own writes
        // in the same transaction (a removal that drops its version entry),
        // so only what is still in use then is refused.
        inTransaction: (db, recorded, saved, parent) => {
          inTransaction?.(db, recorded, saved, parent);
          const inUse = head && recordsInUse(store, prepared.save.removed);
          if (inUse) throw new ArchitectureConflict(inUse);
        },
      },
      owned,
    );
  }
}
/**
 * Restores an earlier checkpoint: saves a new checkpoint whose shared design
 * is the earlier one's, so history is kept and a restore can itself be
 * restored away. Private sources stay as they are now, as when the design
 * folder is loaded (`withLocalDesign`): a source made private since keeps
 * its documents out of the folder. `checkpoint` is an ID or a unique prefix of at least 8
 * characters. The same checks as any save apply; a record the restore would
 * delete while a code link or the open version still uses it is refused.
 * Plan versions and code links are not part of a checkpoint and stay as
 * they are.
 */
export async function restoreArchitectureRevision(
  architecture: ArchitectureAccess,
  checkpoint: string,
  signal: AbortSignal,
  source: string,
  /** The current checkpoint as it was shown: where another is saved since,
   * nothing is done. */
  expected?: string,
) {
  return architectureAccess.write(architecture, signal, async (owned) => {
    const store = await architectureAccess.open(architecture, true);
    const matches =
      store && checkpoint.length >= 8
        ? storeCheckpointsStartingWith(store, checkpoint)
        : [];
    if (!store || matches.length !== 1)
      throw new RequestError(
        matches.length > 1 ? 400 : 404,
        matches.length > 1
          ? `Checkpoint “${checkpoint}” matches several; give more characters.`
          : `No checkpoint “${checkpoint}”. Give a checkpoint ID (at least 8 characters) from the revision list.`,
      );
    const id = matches[0]!;
    const target = (await readStoreIndexKeptAsync(store, id))!,
      head = (await readStoreIndexKeptAsync(store))!;
    if (expected !== undefined && head.id !== expected)
      throw new RequestError(
        409,
        "The plan was changed since. Look again at what would be different.",
      );
    const { current, restored } = restoredDesign(
      store,
      { id: head.id, paths: head.documents.map(({ path }) => path) },
      { id, paths: target.documents.map(({ path }) => path) },
    );
    const same = (documents: { path: string; text: string }[]) =>
      documents
        .map((d) => d.path + "\0" + hash(d.text))
        .sort()
        .join("\n");
    // Unchanged: the head as a copy of its own (the kept one is only lent).
    if (same(restored) === same(current)) {
      await noteLook(store, id, head.id);
      return (await readStoreIndexAsync(store, head.id))!;
    }
    const prepared = await prepareDesign(current, restored, owned);
    const regression = planningIntegrityRegression(head, prepared.index);
    if (regression) throw new ArchitectureConflict(regression);
    if (owned.aborted)
      throw new RequestError(409, "Architecture restore cancelled");
    const label = storeRevisionsById(store, [id])[0]?.label ?? "";
    const saved = await saveStoreCheckpoint(
      store,
      restoredLabel(id, label),
      source,
      prepared.documents,
      prepared.index,
      head.id,
      {
        inTransaction: () => {
          const inUse = removedRecordsInUse(store, head, prepared.index);
          if (inUse) throw new ArchitectureConflict(inUse);
        },
      },
      owned,
    );
    await noteLook(store, id, saved.id);
    return saved;
  });
}
/** Who takes the plan of another line has looked at it: it waits no more. */
async function noteLook(store: ArchitectureStore, line: string, head: string) {
  const branch = storeBranchOf(store, line);
  if (branch?.lineage !== "recorded" || branch.reviewed) return;
  await reviewStoreBranch(store, line, head).catch((error: unknown) => {
    // The plan is taken all the same where another was saved meanwhile.
    if (!(error instanceof ArchitectureConflict)) throw error;
  });
}
export async function nameArchitectureVersion(
  architecture: ArchitectureAccess,
  revision: string,
  label: string,
  signal: AbortSignal,
) {
  if (!label.trim() || label.length > 160)
    throw new RequestError(400, "Choose a version name of 1–160 characters");
  return architectureAccess.write(architecture, signal, async (owned) => {
    const store = (await architectureAccess.open(architecture, true))!,
      head = await readStoreIndexKeptAsync(store);
    if (!head)
      throw new RequestError(404, "No architecture has been saved yet");
    if (head.id !== revision)
      throw new ArchitectureConflict(
        "The current architecture changed. Return to the current version before naming it.",
      );
    const documents = head.documents.map((document) =>
      readStoreDocument(store, head.id, document.path),
    );
    if (owned.aborted)
      throw new RequestError(409, "Naming the version was cancelled");
    return saveStoreCheckpoint(
      store,
      label,
      personInStudio,
      documents,
      head,
      revision,
      {},
      owned,
    );
  });
}
