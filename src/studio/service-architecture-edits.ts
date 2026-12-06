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
import { planSchema } from "../architecture/schema.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";
import {
  readStoreDocument,
  readStoreIndexAsync,
  reviewStoreBranch,
  saveStoreCheckpoint,
  withdrawStoreBranchReview,
} from "../architecture/store.js";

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
) {
  return architectureAccess.write(architecture, signal, async (owned) => {
    const store = await architectureAccess.open(architecture, true),
      index = store ? await readStoreIndexAsync(store, revision) : undefined;
    if (!store || !index)
      throw new StudioError(404, "Architecture revision not found");
    const head = (await readStoreIndexAsync(store))!;
    if (createOnly && head.documents.some((d) => d.path === path))
      throw new ArchitectureConflict(
        "A document already exists at this path. Choose a new path; the existing document was preserved.",
      );
    const before = index.documents.find((d) => d.path === path);
    const now = head.documents.find((d) => d.path === path);
    if (before?.hash !== now?.hash && now?.hash !== hash(text))
      throw new ArchitectureConflict(
        now
          ? "This document changed since your edit began. Your draft is preserved. Review the current document before applying your changes."
          : "This draft's document is absent from the current architecture. Your text is preserved. Restore it as a new document, or review the deletion before applying it.",
      );
    const documents = head.documents
      .filter((d) => d.path !== path)
      .map((d) => readStoreDocument(store, head.id, d.path));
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
              readStoreDocument(store, head.id, path).text.replace(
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
    const prepared = await prepareAndIndexInWorker(
      head.documents.map((d) => readStoreDocument(store, head.id, d.path)),
      nextDocuments,
      owned,
    );
    const regression =
      planningIntegrityRegression(head, prepared.index) ??
      removedRecordsInUse(store, head, prepared.index);
    if (regression) throw new ArchitectureConflict(regression);
    if (owned.aborted)
      throw new StudioError(409, "Architecture save cancelled");
    return saveStoreCheckpoint(
      store,
      label,
      "Edited in Studio",
      prepared.documents,
      prepared.index,
      head.id,
      {},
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
