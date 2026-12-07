// SPDX-License-Identifier: MIT
/** What indexing one document adds to an architecture build, made from that
 * document alone. Indexing a document only adds to the build (entities,
 * edges, names, owners, catalogues and pending links); it reads nothing
 * another document added. So a document's fragment can be kept by its
 * text, and merging the fragments in document order gives the build that
 * indexing every document in turn gives. */
import type { ArchitectureHeading } from "./headings.js";
import { hashParts } from "../shared/identity.js";
import { remember, textHash, type IndexCache } from "./index-cache.js";
import { parseArchitectureJson } from "./json.js";
import {
  newArchitectureBuild,
  record,
  type ArchitectureBuild,
} from "./model-build.js";
import { indexCatalogue } from "./model-catalogue.js";
import {
  indexDocumentText,
  indexPlan,
  indexSourceCatalogue,
} from "./model-documents.js";
import type { ArchitectureDocument } from "./schema.js";

/** A build's collections from one document, and the visits they took. */
type Fragment = Omit<ArchitectureBuild, "visit"> & { visits: number };

export const visitBudgetError = (maxVisits: number) =>
  Error(
    `Architecture indexing exceeded its ${maxVisits} visit budget; no complete index is claimed.`,
  );

/** Indexes one document into an empty build. */
function documentFragment(
  d: ArchitectureDocument,
  headings: readonly (ArchitectureHeading & { id: string })[],
  maxVisits: number,
): Fragment {
  let visits = 0;
  const build = newArchitectureBuild(() => {
    if (++visits > maxVisits) throw visitBudgetError(maxVisits);
  });
  if (!d.path.startsWith(".pymtheg")) indexDocumentText(build, d, headings);
  if (d.path.toLowerCase().endsWith(".json")) {
    let raw: unknown;
    try {
      const parsedJson = parseArchitectureJson(d.text);
      raw = parsedJson.value;
      if (parsedJson.exactNumbers)
        build.warnings.push(
          `${d.path}: ${parsedJson.exactNumbers} numeric literals are shown as $exactNumber records to preserve their exact values. Original text is retained.`,
        );
    } catch {
      build.warnings.push(
        `${d.path}: retained as text; invalid JSON cannot be indexed.`,
      );
      raw = undefined;
    }
    if (raw === undefined) {
      /* Retained as text. */
    } else if (record(raw) && raw.schema === "pymtheg.source-contracts/v1")
      indexSourceCatalogue(build, d.path, raw);
    else if (record(raw) && raw.schema === "pymtheg.plan/v1")
      indexPlan(build, d.path, raw);
    else indexCatalogue(build, d.path, raw);
  }
  const { visit, ...collections } = build;
  void visit;
  return { ...collections, visits };
}

const append = <K, V>(to: Map<K, V[]>, from: Map<K, V[]>) => {
  for (const [key, values] of from) {
    const list = to.get(key);
    if (list) for (const value of values) list.push(value);
    else to.set(key, values);
  }
};

/** Adds one document's fragment to `build` (a copy of the kept one: the
 * build's later steps change its entities) and returns its visits. */
export function addDocument(
  build: ArchitectureBuild,
  d: ArchitectureDocument,
  headings: readonly (ArchitectureHeading & { id: string })[],
  maxVisits: number,
  cache: IndexCache | undefined,
): number {
  const key = hashParts(
    "fragment",
    d.path,
    textHash(cache, d.text),
    JSON.stringify(headings),
  );
  const kept = remember(cache, key, () =>
    documentFragment(d, headings, maxVisits),
  );
  const f = cache ? structuredClone(kept) : kept;
  for (const entity of f.entities) build.entities.push(entity);
  for (const edge of f.edges) build.edges.push(edge);
  for (const warning of f.warnings) build.warnings.push(warning);
  append(build.buckets, f.buckets);
  append(build.functions, f.functions);
  append(build.typeNames, f.typeNames);
  for (const [entity, names] of f.parameters)
    build.parameters.set(entity, names);
  for (const [k, entity] of f.functionSources)
    build.functionSources.set(k, entity);
  for (const [k, entity] of f.typeSources) build.typeSources.set(k, entity);
  for (const owner of f.owners) build.owners.add(owner);
  for (const catalogue of f.catalogues) build.catalogues.push(catalogue);
  for (const pending of f.pendingEdges) build.pendingEdges.push(pending);
  for (const link of f.foreignLinks) build.foreignLinks.push(link);
  for (const id of f.sharedAcrossDocuments) build.sharedAcrossDocuments.add(id);
  return f.visits;
}
