// SPDX-License-Identifier: MIT
// Architecture edits saved from Studio: branch reviews and their withdrawal,
// edited documents and named versions, each checked against the current head.
import { hash } from "../shared/identity.js";
import { sourceContractsPath } from "../shared/source-contracts.js";
import {
  ArchitectureConflict,
  withNativeDocuments,
  sourceRegistry,
  sourceRegistryPath,
  nativePlanPath,
} from "../architecture/import-merge.js";
import { headingRegistryPath } from "../architecture/headings.js";
import {
  planningIntegrityRegression,
  removedRecordsInUse,
} from "../architecture/planning-integrity.js";
import { prepareAndIndexInWorker } from "../architecture/runner.js";
import { documentPathProblem, planSchema } from "../architecture/schema.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";
import {
  readStoreDocument,
  readStoreIndexAsync,
  reviewStoreBranch,
  saveStoreCheckpoint,
  storeActiveRevisionId,
  storeDocumentHashes,
  withdrawStoreBranchReview,
} from "../architecture/store.js";
import type { CheckpointOptions } from "../architecture/store-content.js";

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
export async function editArchitectureDocument(
  architecture: ArchitectureAccess,
  revision: string,
  path: string,
  text: string,
  label: string,
  signal: AbortSignal,
  createOnly = false,
  /** A write that belongs to this save, made in its transaction. */
  inTransaction?: CheckpointOptions["inTransaction"],
  /** Who made the change, shown with the revision. */
  source = "Edited in Studio",
) {
  const problem = documentPathProblem(path);
  if (problem) throw new StudioError(400, problem);
  return architectureAccess.write(architecture, signal, async (owned) => {
    const store = await architectureAccess.open(architecture, true);
    // A store with no revision yet takes its first document from none ("").
    const first = !!store && !revision && !storeActiveRevisionId(store);
    const atRevision =
      store && !first ? storeDocumentHashes(store, revision) : null;
    if (!store || (!atRevision && !first))
      throw new StudioError(404, "Architecture revision not found");
    const headId = first ? null : storeActiveRevisionId(store)!;
    // The head's documents come from its rows; its index, needed only to
    // compare with the edited one, is built while the edit's own is.
    const headIndex = headId ? readStoreIndexAsync(store, headId) : null;
    headIndex?.catch(() => {}); // Awaited below unless a check refuses first.
    const headDocuments = headId ? storeDocumentHashes(store, headId)! : [];
    if (createOnly && headDocuments.some((d) => d.path === path))
      throw new ArchitectureConflict(
        "A document already exists at this path. Choose a new path; the existing document was preserved.",
      );
    const before = atRevision?.find((d) => d.path === path);
    const now = headDocuments.find((d) => d.path === path);
    if (before?.hash !== now?.hash && now?.hash !== hash(text))
      throw new ArchitectureConflict(
        now
          ? "This document changed since your edit began. Your draft is preserved. Review the current document before applying your changes."
          : "This draft's document is absent from the current architecture. Your text is preserved. Restore it as a new document, or review the deletion before applying it.",
      );
    const documents = headDocuments
      .filter((d) => d.path !== path)
      .map((d) => readStoreDocument(store, headId!, d.path));
    if (
      path === sourceRegistryPath ||
      path === headingRegistryPath ||
      path === sourceContractsPath
    )
      throw new StudioError(
        400,
        "Source ownership is managed by imports; this registry cannot be edited as a document.",
      );
    let storedPlan = false;
    if (now) {
      try {
        storedPlan =
          (
            JSON.parse(
              readStoreDocument(store, headId!, path).text.replace(
                /^\uFEFF/,
                "",
              ),
            ) as { schema?: unknown }
          ).schema === "pymtheg.plan/v1";
      } catch {
        /* An ordinary text document may not be JSON. */
      }
    }
    if (path === nativePlanPath || storedPlan) {
      try {
        planSchema.parse(JSON.parse(text));
      } catch {
        throw new StudioError(
          400,
          "Planning JSON is invalid. Use the planning form, or correct the JSON before saving; the current plan was preserved.",
        );
      }
    }
    documents.push({ path, text });
    const registry = sourceRegistry(documents),
      imported = registry.sources.some((s) =>
        s.documents.some((d) => d.path === path),
      );
    const nextDocuments =
      imported || now?.hash === hash(text)
        ? documents
        : withNativeDocuments(documents, [path]);
    const [head, prepared] = await Promise.all([
      headIndex,
      prepareAndIndexInWorker(
        headDocuments.map((d) => readStoreDocument(store, headId!, d.path)),
        nextDocuments,
        owned,
      ),
    ]);
    // A first save is checked against an empty design, as any later save
    // is against its head: duplicate IDs and the other planning rules hold
    // from the start.
    const regression = planningIntegrityRegression(
      head ?? { ...prepared.index, entities: [], edges: [] },
      prepared.index,
    );
    if (regression) throw new ArchitectureConflict(regression);
    if (owned.aborted)
      throw new StudioError(409, "Architecture save cancelled");
    return saveStoreCheckpoint(
      store,
      label,
      source,
      prepared.documents,
      prepared.index,
      headId,
      {
        // Records the edit deletes are checked after the caller's own writes
        // in the same transaction (a removal that drops its version entry),
        // so only what is still in use then is refused.
        inTransaction: (db, recorded, saved) => {
          inTransaction?.(db, recorded, saved);
          const inUse =
            head && removedRecordsInUse(store, head, prepared.index);
          if (inUse) throw new ArchitectureConflict(inUse);
        },
      },
      owned,
    );
  });
}
export async function nameArchitectureVersion(
  architecture: ArchitectureAccess,
  revision: string,
  label: string,
  signal: AbortSignal,
) {
  if (!label.trim() || label.length > 160)
    throw new StudioError(400, "Choose a version name of 1–160 characters");
  return architectureAccess.write(architecture, signal, async (owned) => {
    const store = (await architectureAccess.open(architecture, true))!,
      head = await readStoreIndexAsync(store);
    if (!head) throw new StudioError(404, "No architecture has been saved yet");
    if (head.id !== revision)
      throw new ArchitectureConflict(
        "The current architecture changed. Return to the current version before naming it.",
      );
    const documents = head.documents.map((document) =>
      readStoreDocument(store, head.id, document.path),
    );
    if (owned.aborted)
      throw new StudioError(409, "Naming the version was cancelled");
    return saveStoreCheckpoint(
      store,
      label,
      "Named in Studio",
      documents,
      head,
      revision,
      {},
      owned,
    );
  });
}
