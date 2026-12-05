// SPDX-License-Identifier: MIT
// Observes a captured TypeScript/JavaScript project. The phases run in a fixed
// order over one shared TsObservation; see the typescript-*.ts modules.
import ts from "typescript";
import { createHash } from "node:crypto";
import { qualifyObservation } from "./partitions.js";
import { json } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { compareText } from "../shared/order.js";
import { type ObservedGraph, type ObservedSource } from "./schema.js";
import {
  bindingWriters,
  decoratorEdges,
  initializerBindings,
} from "./typescript-binding-edges.js";
import { observeDeclarations } from "./typescript-declarations.js";
import { observeExports } from "./typescript-exports.js";
import { inheritanceOrigins } from "./typescript-inheritance.js";
import {
  analyseMutations,
  importedObjectFacts,
} from "./typescript-mutations.js";
import {
  createObservation,
  type ObserveTypescriptOptions,
  type TsObservation,
} from "./typescript-observation.js";
import {
  collectAssignmentOrigins,
  solveOrigins,
} from "./typescript-origins.js";
import { observeReferences } from "./typescript-references.js";
import { sourceModule } from "./typescript-syntax.js";

/** Reads an immutable virtual project. It does not execute or reread target code. */
export function observeTypescript(
  input: readonly ObservedSource[],
  version: ObservedGraph["version"],
  options: ObserveTypescriptOptions = {},
): ObservedGraph {
  const obs = createObservation(input, options);
  collectAssignmentOrigins(obs);
  solveOrigins(obs);
  observeDeclarations(obs);
  const mutations = analyseMutations(obs);
  const writeOwners = bindingWriters(obs, mutations);
  decoratorEdges(obs);
  observeReferences(obs, initializerBindings(obs));
  const exported = observeExports(obs);
  if (!obs.originsComplete) unresolveOriginDependentCalls(obs);
  const observedFiles = observeFiles(obs);
  const { importedWrites, escapedImports } = importedObjectFacts(
    obs,
    mutations,
    writeOwners,
  );
  const inheritance = inheritanceOrigins(obs);
  const { files, virtual, nodes, edges, diagnostics } = obs;
  const reader = {
    id: "typescript-ast/v21",
    version: `${packageVersion}; TypeScript ${ts.version}`,
  };
  const identityHash = createHash("sha256").update(
    json({
      reader,
      projectId: options.projectId ?? null,
      resolutionScope: [...obs.sourcePaths].sort(compareText),
    }),
  );
  for (const file of observedFiles)
    identityHash.update("\n").update(
      json({
        path: file.path,
        hash: file.hash,
        bytes: file.bytes,
        coverage: file.coverage,
      }),
    );
  const partial =
    diagnostics.length ||
    edges.some((edge) => edge.resolution === "unresolved") ||
    options.discoveryComplete === false;
  return qualifyObservation({
    schema: "pymtheg.observed-graph/v1",
    snapshotId: identityHash.digest("hex"),
    projectId: options.projectId ?? null,
    version,
    reader,
    staleFiles: [],
    dependencyModel: "lexical-v2",
    moduleObjectAliases: [
      ...[...obs.forwardedModuleObjects].flatMap((file) =>
        [...(obs.exportObjectAliases.get(file) ?? [])].map((target) => ({
          file: file.slice(1),
          target: target.slice(1),
        })),
      ),
    ],
    opaqueExportFiles: exported.opaqueExportFiles,
    originIndependentTargets: [...obs.originIndependentTargets].filter((id) =>
      obs.retainedIds.has(id),
    ),
    ...(!obs.originsComplete
      ? { requireOriginsIncomplete: true as const }
      : {}),
    commonjsFiles: [...virtual.values()]
      .filter((file) => !!sourceModule(obs, file) && !ts.isExternalModule(file))
      .map((file) => file.fileName.slice(1)),
    moduleMemberAliases: obs.moduleMemberAliases,
    inheritanceOrigins: inheritance,
    inheritanceForwards: obs.inheritanceForwards,
    importedWrites,
    escapedImports,
    exports: exported.exports,
    scope: {
      files: files.map((file) => file.path),
      discoveryComplete: options.discoveryComplete ?? true,
    },
    files: observedFiles,
    nodes,
    edges,
    diagnostics,
    coverage: {
      declarations:
        diagnostics.length || options.discoveryComplete === false
          ? "partial"
          : "complete",
      relationships: partial ? "partial" : "complete",
    },
    completeness: partial ? "partial" : "complete",
    limitations: [...budgetLimitations(obs), ...readerLimitations],
  });
}

// Without complete require origins, only calls to a same-file, module-scoped
// declaration by its own name stay resolved.
function unresolveOriginDependentCalls(obs: TsObservation) {
  for (const edge of obs.edges)
    if (
      edge.kind === "calls" &&
      edge.to &&
      !(
        obs.originIndependentTargets.has(edge.to) &&
        obs.byId.get(edge.to)?.span.file === edge.span.file &&
        edge.targetName === obs.byId.get(edge.to)?.name
      )
    ) {
      edge.to = null;
      edge.resolution = "unresolved";
      edge.targetKind = "unknown";
    }
}

function observeFiles(obs: TsObservation) {
  const { parseFailures, declarationFailures, relationshipFailures, edges } =
    obs;
  return obs.files.map((file) => ({
    path: file.path,
    hash: file.hash,
    bytes: Buffer.byteLength(file.text),
    text: file.text,
    coverage: {
      declarations:
        parseFailures.has("/" + file.path) ||
        declarationFailures.has("/" + file.path)
          ? ("partial" as const)
          : ("complete" as const),
      relationships:
        parseFailures.has("/" + file.path) ||
        relationshipFailures.has("/" + file.path) ||
        edges.some(
          (e) => e.span.file === file.path && e.resolution === "unresolved",
        )
          ? ("partial" as const)
          : ("complete" as const),
    },
  }));
}

function budgetLimitations(obs: TsObservation): string[] {
  const { declarationFailures, relationshipFailures } = obs;
  if (!declarationFailures.size && !relationshipFailures.size) return [];
  const affected = new Set([...declarationFailures, ...relationshipFailures]);
  return [
    `Observation budget omitted declarations in ${declarationFailures.size} of ${obs.files.length} files and relationships in ${relationshipFailures.size} files (${obs.bytes} source bytes; ${obs.budget.visits} visits, limit ${obs.budget.total}). Capture a narrower source scope. Affected files: ${[
      ...affected,
    ]
      .slice(0, 10)
      .map((f) => f.slice(1))
      .join(
        ", ",
      )}${affected.size > 10 ? "; additional affected files are listed in capture diagnostics" : ""}.`,
  ];
}

const readerLimitations = [
  "Observed bodies and signatures do not prove implementation correctness.",
  "Dependency tracking covers captured lexical bindings and resolved calls/types only; dynamic, external and cross-partition dependencies remain unknown.",
  "External and dynamic call targets remain unresolved; their absence cannot establish a missing implementation.",
  "Lexical references retain the first source site per declaration/target pair; they are dependencies, not a count of all read sites.",
  "Anonymous callbacks are attributed to their containing named declaration.",
  "Overload declarations have distinct observation identities; matching across changes requires review.",
];
