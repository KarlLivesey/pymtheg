// SPDX-License-Identifier: MIT
/** What indexing one document adds to an architecture build, made from that
 * document alone. Indexing a document only adds to the build (entities,
 * edges, names, owners, catalogues and pending links); it reads nothing
 * another document added. So a document's fragment can be kept by its
 * text, and merging the fragments in document order gives the build that
 * indexing every document in turn gives. */
import type { ArchitectureHeading } from "./headings.js";
import { hashParts } from "../shared/identity.js";
import { remember, type IndexCache } from "./index-cache.js";
import { documentHash } from "./stored-document.js";
import { readArchitectureJson } from "./json.js";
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
import type { ArchitectureDocument, ArchitectureEntity } from "./schema.js";

/** A build's collections from one document, and the visits they took. */
type Fragment = Omit<ArchitectureBuild, "visit"> & {
  visits: number;
  validPlan: boolean;
};

export const visitBudgetError = (maxVisits: number) =>
  Error(
    `Architecture indexing exceeded its ${maxVisits} visit budget; no complete index is claimed.`,
  );

/** Indexes one document into an empty build. With `heldElsewhere`, a plan
 * that parses gives no records here: they are read where they are kept
 * (native-records.ts). */
function documentFragment(
  d: ArchitectureDocument,
  headings: readonly (ArchitectureHeading & { id: string })[],
  maxVisits: number,
  heldElsewhere: boolean,
  /** What reading it as a plan gave, when it was read so already. */
  planRead?: { exactNumbers: number },
): Fragment {
  let visits = 0;
  let validPlan = false;
  const build = newArchitectureBuild(() => {
    if (++visits > maxVisits) throw visitBudgetError(maxVisits);
  });
  if (!d.path.startsWith(".pymtheg")) indexDocumentText(build, d, headings);
  // A plan whose records are read where they are kept, read as a plan
  // already: what its text gives here is that read's warning, if any.
  if (heldElsewhere && planRead) {
    validPlan = true;
    if (planRead.exactNumbers)
      build.warnings.push(exactNumbersWarning(d.path, planRead.exactNumbers));
  } else if (d.path.toLowerCase().endsWith(".json")) {
    let raw: unknown;
    // Read before parsing: a stored text that is not what its hash says is
    // refused, never reported as invalid JSON.
    const text = d.text;
    try {
      const parsedJson = readArchitectureJson(text);
      raw = parsedJson.value;
      if (parsedJson.exactNumbers)
        build.warnings.push(
          exactNumbersWarning(d.path, parsedJson.exactNumbers),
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
    else if (record(raw) && raw.schema === "pymtheg.plan/v1") {
      validPlan = indexPlan(build, d.path, raw, heldElsewhere);
    } else indexCatalogue(build, d.path, raw);
  }
  const { visit, ...collections } = build;
  void visit;
  return { ...collections, visits, validPlan };
}

const exactNumbersWarning = (path: string, count: number) =>
  `${path}: ${count} numeric literals are shown as $exactNumber records to preserve their exact values. Original text is retained.`;

const append = <K, V>(to: Map<K, V[]>, from: Map<K, V[]>) => {
  for (const [key, values] of from) {
    const list = to.get(key);
    if (list) for (const value of values) list.push(value);
    else to.set(key, values);
  }
};

/** A copy of a kept fragment that the build's later steps may change:
 * they set an entity's `id` and `conflictOf` and an edge's `unresolved`, and
 * change nothing nested, so entities and edges are copied shallowly and
 * every collection is relinked to the copies. Texts are shared, not copied. */
function copyFragment(f: Fragment): Fragment {
  const copies = new Map<ArchitectureEntity, ArchitectureEntity>();
  const copy = (entity: ArchitectureEntity) => {
    let copied = copies.get(entity);
    if (!copied) copies.set(entity, (copied = { ...entity }));
    return copied;
  };
  const lists = <K>(map: Map<K, ArchitectureEntity[]>) =>
    new Map([...map].map(([key, list]) => [key, list.map(copy)]));
  const single = <K>(map: Map<K, ArchitectureEntity>) =>
    new Map([...map].map(([key, entity]) => [key, copy(entity)]));
  return {
    entities: f.entities.map(copy),
    edges: f.edges.map((edge) => ({ ...edge })),
    warnings: [...f.warnings],
    buckets: lists(f.buckets),
    functions: lists(f.functions),
    typeNames: lists(f.typeNames),
    parameters: new Map(
      [...f.parameters].map(([entity, names]) => [copy(entity), names]),
    ),
    functionSources: single(f.functionSources),
    typeSources: single(f.typeSources),
    owners: new Set(f.owners),
    catalogues: [...f.catalogues],
    pendingEdges: f.pendingEdges.map(({ owner, edge }) => ({
      owner: copy(owner),
      edge: { ...edge },
    })),
    foreignLinks: f.foreignLinks.map((link) => ({
      ...link,
      owner: copy(link.owner),
    })),
    sharedAcrossDocuments: new Set(f.sharedAcrossDocuments),
    // Filled only by the steps across documents: empty in a fragment.
    revisionFamilies: new Map(f.revisionFamilies),
    otherRevisionOnly: new Map(f.otherRevisionOnly),
    visits: f.visits,
    validPlan: f.validPlan,
  };
}

/** Adds one document's fragment to `build` (a copy of the kept one: the
 * build's later steps change its entities) and returns its indexing facts. */
export function addDocument(
  build: ArchitectureBuild,
  d: ArchitectureDocument,
  headings: readonly (ArchitectureHeading & { id: string })[],
  maxVisits: number,
  cache: IndexCache | undefined,
  /** Its plan records are read where they are kept (native-records.ts). */
  heldElsewhere = false,
  /** Reading it as a plan (with the content hash read), when it was read
   * so already: a text of that hash is not read again. */
  planRead?: { hash: string; exactNumbers: number },
): Pick<Fragment, "visits" | "validPlan"> {
  const key = hashParts(
    "fragment",
    d.path,
    documentHash(cache, d),
    JSON.stringify(headings),
    heldElsewhere ? "held elsewhere" : "",
  );
  const read =
    planRead && planRead.hash === documentHash(cache, d) ? planRead : undefined;
  const kept = remember(cache, key, () =>
    documentFragment(d, headings, maxVisits, heldElsewhere, read),
  );
  const f = cache ? copyFragment(kept) : kept;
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
  for (const [k, family] of f.revisionFamilies)
    build.revisionFamilies.set(k, family);
  for (const [k, noted] of f.otherRevisionOnly)
    build.otherRevisionOnly.set(k, noted);
  for (const id of f.sharedAcrossDocuments) build.sharedAcrossDocuments.add(id);
  return { visits: f.visits, validPlan: f.validPlan };
}
