// SPDX-License-Identifier: MIT
// Source attention for plans that link source components: captures the linked
// files in bounded batches and reports planning issues against them, keeping
// each scope's findings when another scope is unavailable.
import { relative, resolve } from "node:path";
import { loadConfig } from "../project/config.js";
import { staleSourcesAsync } from "../language/project.js";
import { errorMessage } from "../shared/error-message.js";
import { hash, json } from "../shared/identity.js";
import { sourceContractsPath } from "../shared/source-contracts.js";
import type { SourceCatalogue } from "../architecture/source-contracts.js";
import { sourcePlanningIssues } from "../architecture/source-work.js";
import { sourceRegistryPath } from "../architecture/import-merge.js";
import {
  type ArchitectureStore,
  readStoreDocument,
} from "../architecture/store.js";
import { implementationDesignPlans } from "../implementation/design-attention.js";
import type { queryImplementation } from "../implementation/query-runner.js";
import { StudioError } from "./errors.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import * as sourceCatalogues from "./service-source-catalogue.js";

async function sourceAttentionCatalogue(
  sources: SourceCatalogues,
  plans: Parameters<typeof sourcePlanningIssues>[0],
  signal: AbortSignal,
): Promise<SourceCatalogue | { unavailable: string }> {
  const project = await sources.host.project();
  const files = [
    ...new Set(
      plans.flatMap((plan) =>
        plan.record.links
          .filter((link) => link.target.startsWith("source:"))
          .map((link) => link.target.slice(7, link.target.lastIndexOf("#"))),
      ),
    ),
  ].sort();
  const entries = new Map<string, SourceCatalogue["entries"][number]>();
  const dependencies = new Map<
    string,
    SourceCatalogue["dependencies"][number]
  >();
  const failures = new Map<string, string>(),
    missing = new Set<string>(),
    unstable = new Set<string>();
  const fileHashes = new Map<string, string>();
  let retainedBytes = 0;
  // A previously captured import can disappear without being a direct link.
  // Check its identity separately; failure to load a root is not evidence that
  // every recorded dependency is merely waiting for a syntax repair.
  const expectedFiles = new Set(
    plans.flatMap((plan) =>
      Object.keys(plan.record.sourceExpectations ?? {}).map((id) =>
        id.slice(7, id.lastIndexOf("#")),
      ),
    ),
  );
  const directFiles = new Set(files);
  for (const file of expectedFiles) {
    signal.throwIfAborted();
    if (directFiles.has(file)) continue;
    try {
      await sources.host.path(file);
    } catch (error) {
      if (error instanceof StudioError && error.status === 404)
        missing.add(file);
      else
        failures.set(
          file,
          error instanceof Error ? error.message : String(error),
        );
    }
  }
  const capture = async (batch: string[]): Promise<void> => {
    signal.throwIfAborted();
    const present: string[] = [];
    for (const file of batch) {
      try {
        await sources.host.path(file);
        present.push(file);
      } catch (error) {
        if (error instanceof StudioError && error.status === 404)
          missing.add(file);
        else
          failures.set(
            file,
            error instanceof Error ? error.message : String(error),
          );
      }
    }
    if (!present.length) return;
    try {
      const catalogue = await sourceCatalogues.capture(
        sources,
        signal,
        present[0],
        {
          project,
          additionalFiles: present.slice(1),
        },
      );
      const additions = catalogue.entries.filter(
        (entry) =>
          !entries.has(entry.id) ||
          entries.get(entry.id)!.sourceHash !== entry.sourceHash,
      );
      const newEdges = catalogue.dependencies
        .map((edge) => [json(edge), edge] as const)
        .filter(([key]) => !dependencies.has(key));
      const bytes =
        Buffer.byteLength(json(additions)) +
        newEdges.reduce((total, [key]) => total + Buffer.byteLength(key), 0);
      if (retainedBytes + bytes > 32 * 1024 * 1024) {
        for (const file of present)
          failures.set(
            file,
            "Source attention reached its 32 MiB evidence budget; narrow the selected plans.",
          );
        return;
      }
      retainedBytes += bytes;
      for (const entry of catalogue.entries) {
        if (
          fileHashes.has(entry.file) &&
          fileHashes.get(entry.file) !== entry.sourceHash
        )
          unstable.add(entry.file);
        fileHashes.set(entry.file, entry.sourceHash);
        entries.set(entry.id, entry);
      }
      for (const [key, edge] of newEdges) dependencies.set(key, edge);
      for (const file of catalogue.incompleteFiles)
        failures.set(file, "Source syntax is incomplete.");
      for (const diagnostic of catalogue.diagnostics)
        if (diagnostic.code !== "scope" && diagnostic.file !== ".")
          failures.set(diagnostic.file, diagnostic.message);
    } catch (error) {
      signal.throwIfAborted();
      if (present.length > 1) {
        const middle = Math.floor(present.length / 2);
        await capture(present.slice(0, middle));
        await capture(present.slice(middle));
      } else
        failures.set(
          present[0]!,
          error instanceof Error ? error.message : String(error),
        );
    }
  };
  for (let offset = 0; offset < files.length; offset += 32)
    await capture(files.slice(offset, offset + 32));
  for (const path of await staleSourcesAsync(
    [...fileHashes].map(([file, expected]) => ({
      file: resolve(sources.root, file),
      hash: expected,
    })),
    signal,
  ))
    unstable.add(relative(sources.root, path));
  if ((await loadConfig(sources.root)).hash !== project.configHash)
    return {
      unavailable:
        "Project configuration changed during source attention; retry the check.",
    };
  for (const file of unstable)
    failures.set(file, "Source changed during this attention check; retry it.");
  const catalogue: SourceCatalogue = {
    schema: "pymtheg.source-contracts/v1",
    snapshotId: hash(
      json([...entries.values()].map((entry) => [entry.id, entry.snapshotId])),
    ),
    entries: [...entries.values()].map((entry) =>
      unstable.has(entry.file)
        ? { ...entry, modelStatus: "incomplete" }
        : entry,
    ),
    dependencies: [...dependencies.values()],
    missingFiles: [...missing],
    incompleteFiles: [...failures.keys()],
    diagnostics: [...failures].map(([file, message]) => ({
      file,
      code: "L003",
      message,
    })),
    meaning:
      "Source attention combines independently captured scopes. Each entry retains its snapshot; unavailable scopes do not erase other findings.",
  };
  return catalogue;
}
export async function sourceAttention(
  sources: SourceCatalogues,
  plans: Parameters<typeof sourcePlanningIssues>[0],
  signal: AbortSignal,
) {
  return sourcePlanningIssues(
    plans,
    await sourceAttentionCatalogue(sources, plans, signal),
  );
}
export async function implementationDesignAttention(
  sources: SourceCatalogues,
  plan: Parameters<typeof queryImplementation>[0],
  store: ArchitectureStore,
  signal: AbortSignal,
  selectedPlan?: string,
) {
  const path = sourceContractsPath;
  if (
    plan.index.documents.some((d) => d.path === sourceRegistryPath) &&
    !plan.documents.some((d) => d.path === sourceRegistryPath)
  )
    plan.documents.push(
      readStoreDocument(store, plan.index.id, sourceRegistryPath),
    );
  if (
    plan.index.documents.some((d) => d.path === path) &&
    !plan.documents.some((d) => d.path === path)
  )
    plan.documents.push(readStoreDocument(store, plan.index.id, path));
  let plans: ReturnType<typeof implementationDesignPlans>;
  try {
    plans = implementationDesignPlans(plan);
  } catch (error) {
    signal.throwIfAborted();
    return {
      issues: plan.index.entities
        .filter((e) => e.planning || e.id.startsWith("source:"))
        .map((e) => ({
          id: e.id,
          kind: "unknown-link-review" as const,
          origin: "authored" as const,
          message:
            "Current design comparison is unavailable: " + errorMessage(error),
          target: e.id,
        })),
      current: [],
    };
  }
  if (!plans.length) return { issues: [], current: [] };
  const catalogue = await sourceAttentionCatalogue(sources, plans, signal);
  const issues = sourcePlanningIssues(plans, catalogue);
  const targets = new Set(
    issues.filter((i) => i.id === selectedPlan).map((i) => i.target),
  );
  return {
    issues,
    current:
      "unavailable" in catalogue
        ? []
        : catalogue.entries
            .filter((e) => targets.has(e.id))
            .map((e) => ({
              id: e.id,
              source: e.source.slice(0, 12000),
              truncated: e.source.length > 12000,
              sourceHash: e.sourceHash,
              fileHash: e.sourceHash,
              declarationHash: e.declarationHash,
            })),
  };
}
