// SPDX-License-Identifier: MIT
// Implementation queries and writes for Studio: the plan/code graph and a
// link's comparison, run in owned workers, and retaining or linking captured
// code versions.
import { captureImplementation } from "../implementation/capture.js";
import { implementationComparisonQuerySchema } from "../implementation/comparison-protocol.js";
import {
  queryImplementationComparison,
  queryImplementation,
} from "../implementation/query-runner.js";
import {
  bindingsPath,
  implementationBindingsSchema,
  readImplementation,
  readImplementationDocuments,
  retainObservation,
  bindImplementation,
  unlinkImplementation as unbindImplementation,
  observationPath,
} from "../implementation/workspace.js";
import {
  captureCodeSchema,
  bindCodeSchema,
  unlinkCodeSchema,
  implementationQuerySchema,
} from "../implementation/protocol.js";
import {
  sourceCatalogue as projectSourceCatalogue,
  retainSourceCatalogue,
} from "../architecture/source-contracts.js";
import { ArchitectureConflict } from "../architecture/import-merge.js";
import type { ArchitectureDocument } from "../architecture/schema.js";
import {
  sourceContractsPath,
  sourceCatalogueSchema,
} from "../shared/source-contracts.js";
import { json } from "../shared/identity.js";
import type { ProjectIR } from "../semantic/core.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import { implementationDesignAttention } from "./service-source-attention.js";
import * as architectureAccess from "./service-architecture-access.js";
import {
  readStoreDocument,
  readStoreIndexAsync,
} from "../architecture/store.js";

/** What implementation queries borrow from the Studio service that owns them. */
export interface ImplementationQueryContext {
  readonly architecture: ArchitectureAccess;
  readonly sources: SourceCatalogues;
  isClosed(): boolean;
  /** Registers a cancellable query so closing Studio aborts and awaits it. */
  track<T>(abort: AbortController, done: Promise<T>): Promise<T>;
}

export async function implementationGraph(
  context: ImplementationQueryContext,
  raw: unknown,
  signal: AbortSignal = new AbortController().signal,
) {
  const query = implementationQuerySchema.parse(raw);
  const store = await architectureAccess.open(context.architecture);
  if (!store) {
    if (query.planRevision || query.codeRevision)
      throw new StudioError(404, "Implementation revision not found");
    return null;
  }
  const active = await readStoreIndexAsync(store);
  const plan = await readImplementationDocuments(
    store,
    query.planRevision,
    false,
  );
  if (!plan) {
    if (query.planRevision)
      throw new StudioError(404, "Plan revision not found");
    return null;
  }
  for (const document of new Set(
    plan.index.entities
      .filter((entity) => entity.planning)
      .map((entity) => entity.document),
  )) {
    if (!plan.documents.some((d) => d.path === document))
      plan.documents.push(readStoreDocument(store, plan.index.id, document));
  }
  if (query.detailId && query.mode !== "existing") {
    const entity = plan.index.entities.find((e) => e.id === query.detailId);
    if (entity && !plan.documents.some((d) => d.path === entity.document))
      plan.documents.push(
        readStoreDocument(store, plan.index.id, entity.document),
      );
  }
  const code = query.codeRevision
    ? await readImplementationDocuments(store, query.codeRevision, false)
    : plan;
  if (query.codeRevision && !code)
    throw new StudioError(404, "Code revision not found");
  const abort = new AbortController();
  const combined = AbortSignal.any([abort.signal, signal]);
  combined.throwIfAborted();
  if (context.isClosed()) throw new StudioError(503, "Studio is closing");
  const designAttention =
    query.mode === "existing"
      ? undefined
      : await implementationDesignAttention(
          context.sources,
          plan,
          store,
          combined,
        );
  const done = queryImplementation(
    { ...plan, designAttention },
    code,
    query,
    active?.id ?? null,
    combined,
  );
  const result = await context.track(abort, done);
  const codeHash = code?.index.documents.find(
    (d) => d.path === observationPath,
  )?.hash;
  return {
    ...result,
    linkAllowed:
      !!codeHash &&
      plan.index.id === active?.id &&
      codeHash ===
        active.documents.find((d) => d.path === observationPath)?.hash,
  };
}
export async function implementationComparison(
  context: ImplementationQueryContext,
  raw: unknown,
  signal: AbortSignal = new AbortController().signal,
) {
  const query = implementationComparisonQuerySchema.parse(raw);
  const store = await architectureAccess.open(context.architecture);
  if (!store)
    throw new StudioError(404, "No retained architecture is available.");
  const active = await readStoreIndexAsync(store);
  const plan = await readImplementationDocuments(
    store,
    query.planRevision,
    false,
  );
  const code =
    query.codeRevision === plan?.index.id
      ? plan
      : await readImplementationDocuments(store, query.codeRevision, false);
  if (!plan || !code)
    throw new StudioError(404, "A selected retained version is unavailable.");
  const entity = plan.index.entities.find((e) => e.id === query.planId);
  if (entity && !plan.documents.some((d) => d.path === entity.document))
    plan.documents.push(
      readStoreDocument(store, plan.index.id, entity.document),
    );
  // Decode and search large graphs in the owned worker, not on the event loop.
  const links = plan.documents.find((d) => d.path === bindingsPath);
  const binding = links
    ? implementationBindingsSchema
        .parse(JSON.parse(links.text))
        .bindings.find(
          (b) => b.planId === query.planId && b.nodeId === query.nodeId,
        )
    : null;
  if (!binding)
    throw new StudioError(404, "Choose a retained plan/declaration link.");
  let baseline = null;
  let unavailable: string | null = binding.reviewedRevision
    ? null
    : "This legacy link has no retained review checkpoint. Inspect current source and explicitly review it to establish a baseline.";
  if (binding.reviewedRevision) {
    try {
      baseline = await readImplementationDocuments(
        store,
        binding.reviewedRevision,
        false,
      );
    } catch {
      unavailable =
        "The reviewed checkpoint is unavailable or invalid in this history. No baseline was inferred.";
    }
    if (!baseline && !unavailable)
      unavailable =
        "The reviewed checkpoint is absent from this history. No baseline was inferred.";
  }
  const abort = new AbortController();
  const combined = AbortSignal.any([abort.signal, signal]);
  combined.throwIfAborted();
  if (context.isClosed()) throw new StudioError(503, "Studio is closing");
  const designAttention = await implementationDesignAttention(
    context.sources,
    plan,
    store,
    combined,
    query.planId,
  );
  const done = queryImplementationComparison(
    { ...plan, designAttention },
    code,
    baseline,
    query,
    unavailable,
    active?.id ?? null,
    combined,
  );
  const result = await context.track(abort, done);
  const codeHash = code.index.documents.find(
    (d) => d.path === observationPath,
  )?.hash;
  return {
    ...result,
    reviewAllowed:
      result.after.available &&
      !!codeHash &&
      plan.index.id === active?.id &&
      codeHash ===
        active.documents.find((d) => d.path === observationPath)?.hash,
  };
}
export async function observeImplementation(
  architecture: ArchitectureAccess,
  root: string,
  model: (runId: string) => ProjectIR | undefined,
  raw: unknown,
  signal: AbortSignal,
) {
  const request = captureCodeSchema.parse(raw);
  return architectureAccess.write(architecture, signal, async (owned) => {
    const graph = await captureImplementation(
      root,
      request.files,
      request.label,
      owned,
    );
    let planDocument: ArchitectureDocument | undefined;
    if (request.runId) {
      const ir = model(request.runId);
      if (!ir)
        throw new StudioError(
          409,
          "Check your design again before capturing it with this code version.",
        );
      const current = await architectureAccess.open(architecture);
      const state = current
        ? await readImplementation(current, undefined, false)
        : null;
      const old = state?.documents.find((d) => d.path === sourceContractsPath);
      const catalogue = retainSourceCatalogue(
        old ? sourceCatalogueSchema.parse(JSON.parse(old.text)) : null,
        projectSourceCatalogue(ir, root),
      );
      planDocument = { path: sourceContractsPath, text: json(catalogue) };
    }
    // D22: an expected revision an empty project cannot have fails before
    // the first write initialises anything.
    if (
      request.expectedRevision !== null &&
      !(await architectureAccess.open(architecture))
    )
      throw new ArchitectureConflict(
        "Architecture changed. Refresh before retaining this code version.",
      );
    const store = (await architectureAccess.open(architecture, true))!;
    return retainObservation(
      store,
      graph,
      request.expectedRevision,
      owned,
      planDocument,
    );
  });
}
export async function linkImplementation(
  architecture: ArchitectureAccess,
  raw: unknown,
  signal: AbortSignal,
) {
  const request = bindCodeSchema.parse(raw);
  return architectureAccess.write(architecture, signal, async (owned) =>
    bindImplementation(
      (await architectureAccess.open(architecture, true))!,
      request,
      owned,
    ),
  );
}
export async function unlinkImplementation(
  architecture: ArchitectureAccess,
  raw: unknown,
  signal: AbortSignal,
) {
  const request = unlinkCodeSchema.parse(raw);
  return architectureAccess.write(architecture, signal, async (owned) =>
    unbindImplementation(
      (await architectureAccess.open(architecture, true))!,
      request,
      owned,
    ),
  );
}
