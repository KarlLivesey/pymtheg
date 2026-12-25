// SPDX-License-Identifier: MIT
/**
 * Review gates read from, and written to, the design (review-gate.ts): a
 * gate is the document `architecture/reviews/<id>.json` of the head
 * revision, written as one checkpoint like any design document.
 */
import {
  lockError,
  projectRoot,
  withReadStore,
  withStore,
} from "./code-links-store.js";
import { fileNameProblem } from "./design-text.js";
import { localPaths } from "./design-local.js";
import {
  ArchitectureConflict,
  DocumentChanged,
  rebaseWhenStale,
  sourceRegistry,
  sourceRegistryPath,
  StaleRevision,
  withoutNativeDocument,
} from "./import-merge.js";
import { documentSetHash } from "./manifest.js";
import type {
  RecordReadInput,
  RecordWriteInput,
} from "./plan-versions-store.js";
import { PlanVersionError } from "./plan-versions.js";
import {
  addScore,
  defineGate,
  freezeRound,
  gateStatus,
  gateText,
  parseGate,
  reconcile,
  reviewGateFolder,
  reviewGatePath,
  reviewerKey,
  requireFrozenTarget,
  targetStatus,
  type ReviewTarget,
  type GateDefinition,
  type GateStatus,
  type ReviewGate,
} from "./review-gate.js";
import type { ArchitectureDocument } from "./schema.js";
import {
  findStoreDocument,
  readStoreDocument,
  storeActiveRevisionId,
  storeDocumentHashes,
  type ArchitectureStore,
} from "./store.js";
import { reviewSources } from "./review-sources.js";
import { reviewTargets } from "./review-targets.js";

/** What the head holds for review: its revision, every gate, the content
 * hash of a set of inputs, and the documents only
 * private sources hold. */
function headReview(store: ArchitectureStore) {
  const revision = storeActiveRevisionId(store) ?? "";
  const hashes = revision
    ? storeDocumentHashes(store, revision)
    : new Map<string, string>();
  const read = (path: string) => readStoreDocument(store, revision, path).text;
  const registry = sourceRegistry(
    hashes.has(sourceRegistryPath)
      ? [{ path: sourceRegistryPath, text: read(sourceRegistryPath) }]
      : [],
  );
  const local = localPaths(registry, hashes.keys());
  const originals = (root: string, paths: Set<string>, signal?: AbortSignal) =>
    reviewSources(root, registry.sources, read, paths, signal);
  const gates = [...hashes.keys()]
    .filter((p) => p.startsWith(reviewGateFolder) && p.endsWith(".json"))
    .sort()
    .map((path) => ({
      path,
      gateHash: hashes.get(path)!,
      gate: parseGate(path, read(path)),
    }));
  const input = (paths: readonly string[]) => ({
    hash: documentSetHash(
      paths
        .filter((p) => hashes.has(p))
        .map((p) => ({ path: p, hash: hashes.get(p)! })),
    ),
    missing: paths.filter((p) => !hashes.has(p)),
  });
  return { revision, gates, input, local, originals };
}

type StoredGateStatus = GateStatus & { gateHash: string };

/** Every gate's status, or one gate's (`gate`). */
export async function reviewStatus(
  input: RecordReadInput & {
    gate?: string | undefined;
    checkSources?: boolean;
  },
): Promise<{ revision: string; gates: StoredGateStatus[] }> {
  const root = await projectRoot(input.root);
  return withStore(
    root,
    false,
    input.writer,
    async (store) => {
      if (!store) return { revision: "", gates: [] };
      const head = headReview(store);
      const chosen = input.gate
        ? head.gates.filter((g) => g.gate.id === input.gate)
        : head.gates;
      if (input.gate && !chosen.length)
        throw new PlanVersionError(
          "invalid-input",
          `No review gate ${input.gate}. Define it first (review define).`,
        );
      // Gates can share targets. Read each record once across all batches.
      const targets = new Set<string>();
      for (const { gate } of chosen)
        for (const target of gate.targets) targets.add(target);
      const records = reviewTargets(store, head.revision, [...targets]);
      const paths = new Set(chosen.flatMap(({ gate }) => gate.inputs));
      for (const record of records.values()) paths.add(record.document);
      const originals =
        input.checkSources && paths.size
          ? await head.originals(root, paths, input.signal)
          : undefined;
      return {
        revision: head.revision,
        gates: chosen.map(({ path, gate, gateHash }) => {
          const now = head.input(gate.inputs);
          const status = gateStatus(
            gate,
            path,
            now.hash,
            now.missing,
            records,
            head.local,
          );
          if (originals?.size) {
            status.inputSources = gate.inputs.map(
              (path) => originals.get(path) ?? null,
            );
            for (const item of status.items) {
              const record = records.get(item.target);
              const state = record && originals.get(record.document);
              if (state) item.sourceState = state;
            }
          }
          return { ...status, gateHash };
        }),
      };
    },
    false,
    input.designLoaded,
  );
}

/** One counted score or decision from the displayed round. An ordinal belongs
 * to that revision's totals, after excluding the target's owner. */
export async function reviewScore(
  input: RecordReadInput & {
    revision: string;
    path: string;
    target: string;
    index: number | "decision";
  },
) {
  const { path, target, revision, index } = input;
  const root = await projectRoot(input.root);
  return withReadStore(root, input, (store) => {
    if (!store || storeActiveRevisionId(store) !== revision)
      return { changed: true };
    const document =
      path.startsWith(reviewGateFolder) && path.endsWith(".json")
        ? findStoreDocument(store, revision, path)
        : undefined;
    if (document?.path !== path)
      throw new PlanVersionError("invalid-input", "No such review gate.");
    const gate = parseGate(path, document.text);
    if (!gate.targets.includes(target))
      throw new PlanVersionError("invalid-input", "No such review target.");
    const records = reviewTargets(store, revision, [target]);
    const status = targetStatus(
      gate,
      target,
      records.get(target)?.owner,
      records.has(target),
    );
    const round = gate.rounds.at(-1)!;
    if (index === "decision") {
      const decision = round.reconciliations.find((r) => r.target === target);
      if (status.reconciled === undefined || !decision)
        throw new PlanVersionError(
          "invalid-input",
          "No reconciliation for this target.",
        );
      return { by: decision.by, reason: decision.reason };
    }
    const total = status.totals[index];
    const score =
      total &&
      round.scores.findLast(
        (s) =>
          s.target === target &&
          reviewerKey(s.reviewer) === reviewerKey(total.reviewer),
      );
    if (!score)
      throw new PlanVersionError("invalid-input", "No such review score.");
    return { points: score.points, evidence: score.evidence };
  });
}

export type ReviewChange =
  | ({
      op: "define";
      /** The gate document when the edit began, or null to create only. */
      expectedGateHash?: string | null | undefined;
    } & GateDefinition)
  | { op: "freeze"; id: string; expectedGateHash?: string | undefined }
  | {
      op: "score";
      id: string;
      target: string;
      reviewer: string;
      points: Record<string, number>;
      evidence?: string | undefined;
      /** The round the score was made in (the status read before it). */
      round: number;
      expectedFrozenAt?: string | undefined;
      useImportedCopy?: boolean | undefined;
    }
  | {
      op: "reconcile";
      id: string;
      target: string;
      total: number;
      reason: string;
      by: string;
      expectedRevision?: string | undefined;
      useImportedCopy?: boolean | undefined;
    };

/** Applies one gate change and saves the gate as a checkpoint; answers with
 * the gate's status after it. */
export async function changeReview(
  input: RecordWriteInput & { change: ReviewChange },
): Promise<StoredGateStatus & { checkpoint: string }> {
  const change = input.change;
  const nameProblem = fileNameProblem(change.id, "The gate name");
  if (nameProblem) throw new PlanVersionError("invalid-input", nameProblem);
  const root = await projectRoot(input.root);
  const path = reviewGatePath(change.id);
  // Another writer's save of the gate since it was read (another reviewer's
  // score) is not a conflict: the change is made again on the newer gate,
  // where only a real conflict is refused.
  const checkpoint = await rebaseWhenStale(async () => {
    const prepared = await prepare(input, root, path);
    try {
      return await saveGate(
        input,
        root,
        prepared.revision,
        path,
        gateText(prepared.gate),
        `Review ${change.op} ${change.id}`,
      );
    } catch (error) {
      throw error instanceof DocumentChanged
        ? new StaleRevision(error.message)
        : error;
    }
  }).catch((error: unknown) => {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    if (error instanceof ArchitectureConflict)
      throw new PlanVersionError(
        "conflict",
        `Gate ${change.id} kept changing while this ${change.op} was made, so nothing was saved: ${error.message} Read the gate again (review) and retry.`,
      );
    throw error;
  });
  const status = await reviewStatus({ ...input, gate: change.id });
  return { ...status.gates[0]!, checkpoint };
}

function checkGateHash(
  id: string,
  expected: string | null | undefined,
  actual: string | undefined,
) {
  if (expected !== undefined && expected !== (actual ?? null))
    throw new PlanVersionError(
      "conflict",
      expected === null
        ? `Gate ${id} already exists. Choose another name or edit the existing gate.`
        : `Gate ${id} changed or was removed. Check the current gates before trying again.`,
    );
}

/** Removes a gate: a checkpoint without its document. Its rounds and scores
 * stay in the design's history. */
export async function removeReview(
  input: RecordWriteInput & {
    id: string;
    expectedGateHash?: string | undefined;
  },
): Promise<{ removed: string; checkpoint: string }> {
  const nameProblem = fileNameProblem(input.id, "The gate name");
  if (nameProblem) throw new PlanVersionError("invalid-input", nameProblem);
  const root = await projectRoot(input.root);
  const path = reviewGatePath(input.id);
  const checkpoint = await rebaseWhenStale(async () => {
    const head = await withStore(root, false, input.writer, (store) => {
      const found = store && headReview(store);
      const stored = found?.gates.find((g) => g.path === path);
      checkGateHash(input.id, input.expectedGateHash, stored?.gateHash);
      if (!found || !stored)
        throw new PlanVersionError(
          "invalid-input",
          `No review gate ${input.id}.`,
        );
      return {
        revision: found.revision,
        // The stored text as it is, so the save changes nothing but the
        // gate's removal.
        text: readStoreDocument(store, found.revision, path).text,
      };
    });
    try {
      return await saveGate(
        input,
        root,
        head.revision,
        path,
        head.text,
        `Review remove ${input.id}`,
        (documents) => withoutNativeDocument(documents, path),
      );
    } catch (error) {
      throw error instanceof DocumentChanged
        ? new StaleRevision(error.message)
        : error;
    }
  }).catch((error: unknown) => {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    if (error instanceof ArchitectureConflict)
      throw new PlanVersionError(
        "conflict",
        `Gate ${input.id} kept changing while it was being removed, so nothing was saved: ${error.message} Read the gate again (review) and retry.`,
      );
    throw error;
  });
  return { removed: input.id, checkpoint };
}

/** The gate after the change, prepared from the head as it is now. */
function prepare(
  input: RecordWriteInput & { change: ReviewChange },
  root: string,
  path: string,
) {
  const change = input.change;
  return withStore(root, false, input.writer, async (store) => {
    if (!store)
      throw new PlanVersionError(
        "no-plan",
        "This project has no design yet: plan its records first.",
      );
    const head = headReview(store);
    const stored = head.gates.find((g) => g.path === path);
    if (change.op === "define" || change.op === "freeze")
      checkGateHash(change.id, change.expectedGateHash, stored?.gateHash);
    const before = stored?.gate ?? null;
    if (change.op !== "define" && !before)
      throw new PlanVersionError(
        "invalid-input",
        `No review gate ${change.id}. Define it first (review define).`,
      );
    const frozenHashes = (
      ids: string[],
      records: ReadonlyMap<string, ReviewTarget>,
    ) =>
      ids.map((id) => {
        const record = records.get(id);
        if (record && head.local.has(record.document)) {
          // A target can become private after scoring. Freeze it as
          // missing so the new, unscored round can be redefined.
          if (change.op === "freeze") return null;
          throw new PlanVersionError(
            "invalid-input",
            "A shared gate cannot freeze a record from a private source.",
          );
        }
        return record?.hash ?? null;
      });
    let gate: ReviewGate;
    switch (change.op) {
      case "define": {
        const records = reviewTargets(store, head.revision, change.targets);
        const unknown = change.targets.filter((t) => !records.has(t));
        if (unknown.length)
          throw new PlanVersionError(
            "item-not-found",
            `No planning record ${unknown.join(", ")}. A gate reviews records the plan holds.`,
            unknown,
          );
        const missing = head.input(change.inputs).missing;
        if (missing.length)
          throw new PlanVersionError(
            "invalid-input",
            `No design document ${missing.join(", ")}. A gate freezes documents the design holds.`,
          );
        // A gate is shared with the design (the design folder, history
        // exports), so it names no document a private source keeps on this
        // machine: not even its path may leave it.
        const local = change.inputs.filter((p) => head.local.has(p));
        if (local.length)
          throw new PlanVersionError(
            "invalid-input",
            `${local.join(", ")} ${local.length === 1 ? "is a document" : "are documents"} of a private source, which stays on this machine. A review gate is shared with the design, so its inputs are shared documents; choose shared ones.`,
          );
        gate = defineGate(
          before,
          change,
          head.input(change.inputs).hash,
          head.revision,
          frozenHashes(change.targets, records),
        );
        break;
      }
      case "freeze": {
        const records = reviewTargets(store, head.revision, before!.targets);
        gate = freezeRound(
          before!,
          head.input(before!.inputs),
          head.revision,
          frozenHashes(before!.targets, records),
        );
        break;
      }
      case "score":
      case "reconcile": {
        // Check again on every rebase. Another round or another score can
        // leave the same target disputed for a different reason.
        if (
          change.op === "reconcile" &&
          change.expectedRevision &&
          change.expectedRevision !== head.revision
        )
          throw new PlanVersionError(
            "conflict",
            "The design changed. Review the current scores before reconciling.",
          );
        const records = reviewTargets(store, head.revision, [change.target]);
        const record = records.get(change.target);
        if (
          !record ||
          (before!.rounds.at(-1)!.targetHashes &&
            head.local.has(record.document))
        )
          throw new PlanVersionError(
            "item-not-found",
            `No shared planning record ${change.target}. Define gate ${change.id} again with the records it reviews.`,
            [change.target],
          );
        const { owner, hash } = record;
        requireFrozenTarget(before!, change.target, hash);
        const frozen = head.input(before!.inputs);
        if (!change.useImportedCopy) {
          const originals = await head.originals(
            root,
            new Set([...before!.inputs, record.document]),
            input.signal,
          );
          for (const [document, state] of originals)
            if (state === "changed")
              throw new PlanVersionError(
                "conflict",
                `The original of ${document} changed since import. Refresh the import or confirm that you reviewed the imported copy (useImportedCopy).`,
                [change.target],
              );
        }
        if (change.op === "reconcile") {
          gate = reconcile(
            before!,
            {
              target: change.target,
              total: change.total,
              reason: change.reason,
              by: change.by,
            },
            owner,
            frozen,
          );
          break;
        }
        gate = addScore(
          before!,
          {
            target: change.target,
            reviewer: change.reviewer,
            points: change.points,
            evidence: change.evidence ?? "",
            revision: head.revision,
          },
          owner,
          frozen,
          change.round,
          change.expectedFrozenAt,
        );
        break;
      }
    }
    return { revision: head.revision, gate };
  });
}

async function saveGate(
  input: RecordWriteInput,
  root: string,
  revision: string,
  path: string,
  text: string,
  label: string,
  related?: (documents: ArchitectureDocument[]) => ArchitectureDocument[],
) {
  const studio = await import("../studio/service.js");
  const service = input.studio ?? studio.createStudioService(root);
  try {
    const saved = await studio.editArchitectureDocument(
      service,
      revision,
      path,
      text,
      label,
      input.signal ?? new AbortController().signal,
      false,
      (_db, _recorded, _saved, parent) => {
        // A target can change without touching the gate document. Retry
        // from the new head so the freeze and every score use one revision.
        if ((parent ?? "") !== revision)
          throw new StaleRevision(
            "The design changed while saving the review.",
          );
      },
      input.source,
      related,
    );
    return saved.id;
  } finally {
    if (!input.studio) await studio.close(service);
  }
}
