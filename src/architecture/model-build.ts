// SPDX-License-Identifier: MIT
import type { z } from "zod";
import type { ArchitectureEntity, ArchitectureEdge } from "./schema.js";
import type { catalogueSchema } from "./model-catalogue.js";

/** Collections that one architecture indexing run fills, in document order. */
export interface ArchitectureBuild {
  entities: ArchitectureEntity[];
  edges: ArchitectureEdge[];
  warnings: string[];
  /** Counts one unit of indexing work against the visit budget. */
  visit: () => void;
  /** Entities by their requested identity, to detect conflicting definitions. */
  buckets: Map<string, ArchitectureEntity[]>;
  functions: Map<string, ArchitectureEntity[]>;
  parameters: Map<ArchitectureEntity, string[] | null>;
  functionSources: Map<string, ArchitectureEntity>;
  typeSources: Map<string, ArchitectureEntity>;
  typeNames: Map<string, ArchitectureEntity[]>;
  owners: Set<string>;
  catalogues: { path: string; value: z.infer<typeof catalogueSchema> }[];
  pendingEdges: {
    owner: ArchitectureEntity;
    edge: Omit<ArchitectureEdge, "from">;
  }[];
  foreignLinks: {
    owner: ArchitectureEntity;
    target: string;
    kind: string;
    /** The kind of definition the link may resolve to; any named one when
     * absent (a review's `targets`). */
    needs?: "function" | "type";
  }[];
  /** Catalogue identities defined once in each of several documents. */
  sharedAcrossDocuments: Set<string>;
  /** Each catalogue that shares stable identities with another (a revision
   * of the same catalogue), mapped to its family's first document. */
  revisionFamilies: Map<string, string>;
  /** Per document, the names it references that only another revision of
   * it defines: they stay unresolved (with a warning naming the others). */
  otherRevisionOnly: Map<
    string,
    { names: Set<string>; documents: Set<string> }
  >;
}

export function newArchitectureBuild(visit: () => void): ArchitectureBuild {
  return {
    entities: [],
    edges: [],
    warnings: [],
    visit,
    buckets: new Map(),
    functions: new Map(),
    parameters: new Map(),
    functionSources: new Map(),
    typeSources: new Map(),
    typeNames: new Map(),
    owners: new Set(),
    catalogues: [],
    pendingEdges: [],
    foreignLinks: [],
    sharedAcrossDocuments: new Set(),
    revisionFamilies: new Map(),
    otherRevisionOnly: new Map(),
  };
}

/** True when each definition comes from a different document, such as
 * revisions of one catalogue that keep their stable IDs. */
export function onePerDocument(
  definitions: readonly ArchitectureEntity[],
): boolean {
  return (
    new Set(definitions.map((d) => d.document)).size === definitions.length
  );
}

/** Whether a definition can make two documents revisions of one catalogue:
 * a function or type whose stable identity the catalogue declares (a
 * function's `symbol`, a type's `number`). A name-derived identity, or a
 * route, command, review, profile or release named in two catalogues, joins
 * no documents. */
export const joinsRevisions = (
  entity: Pick<ArchitectureEntity, "kind" | "identity">,
): boolean =>
  (entity.kind === "function" || entity.kind === "type") &&
  entity.identity === "declared";

/** Groups catalogues that share a declared stable identity (each defined
 * once per document) into revision families. */
export function findRevisionFamilies(build: ArchitectureBuild): void {
  const parent = new Map<string, string>();
  const find = (d: string): string => {
    const p = parent.get(d) ?? d;
    if (p === d) return d;
    const root = find(p);
    parent.set(d, root);
    return root;
  };
  for (const id of build.sharedAcrossDocuments) {
    const bucket = build.buckets.get(id) ?? [];
    if (!bucket.every(joinsRevisions)) continue;
    const [first, ...rest] = bucket.map((e) => e.document);
    for (const other of rest) {
      const [a, b] = [find(first!), find(other)];
      if (a !== b) parent.set(b, a);
    }
  }
  for (const document of parent.keys())
    build.revisionFamilies.set(document, find(document));
  for (const root of new Set(build.revisionFamilies.values()))
    build.revisionFamilies.set(root, root);
}

/** The kind of definition an edge of `kind` resolves to: a type reference
 * to a type (by name), any edge of a function's call list to a function (by
 * its catalogue ID), as `indexTypeReferences` and `indexCallEdges` look them
 * up; and so a route's callee, a command's `invokes` and an evaluator
 * (`resolveForeignLinks`). */
export const edgeTargetKind = (kind: string): "type" | "function" =>
  kind === "uses-type" ? "type" : "function";

/** The definition `name` in `document` refers to: the single one in that
 * document; else, unless another revision of the document defines it (a
 * stale reference to a definition the revision dropped), the single
 * unconflicted one in the project. */
export function chooseDefinition(
  build: ArchitectureBuild,
  definitions: readonly ArchitectureEntity[] | undefined,
  document: string,
  name: string,
): ArchitectureEntity | undefined {
  if (!definitions) return undefined;
  // Ambiguity is between distinct definitions, however a list was gathered.
  definitions = [...new Set(definitions)];
  const local = definitions.filter((d) => d.document === document);
  if (local.length) return local.length === 1 ? local[0] : undefined;
  const family = build.revisionFamilies.get(document);
  const revisions = family
    ? definitions.filter(
        (d) => build.revisionFamilies.get(d.document) === family,
      )
    : [];
  if (revisions.length) {
    const noted = build.otherRevisionOnly.get(document) ?? {
      names: new Set<string>(),
      documents: new Set<string>(),
    };
    noted.names.add(name);
    for (const d of revisions) noted.documents.add(d.document);
    build.otherRevisionOnly.set(document, noted);
    return undefined;
  }
  return definitions.length === 1 && !definitions[0]!.conflictOf
    ? definitions[0]
    : undefined;
}

export function addEntity(
  build: ArchitectureBuild,
  entity: ArchitectureEntity,
): ArchitectureEntity {
  build.entities.push(entity);
  // A new bucket is made holding its first entity: most identities have
  // one, and a list made empty and pushed to keeps room for sixteen.
  const bucket = build.buckets.get(entity.id);
  if (bucket) bucket.push(entity);
  else build.buckets.set(entity.id, [entity]);
  return entity;
}

export function addTypeName(
  build: ArchitectureBuild,
  name: string,
  entity: ArchitectureEntity,
): void {
  const group = build.typeNames.get(name);
  // A type found under one name twice (its `rustPath` is its name) is still
  // one definition.
  if (!group) build.typeNames.set(name, [entity]);
  else if (!group.includes(entity)) group.push(entity);
}

export const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Search decoded values; schema/field names are not authored content. */
export function recordText(value: unknown, visit: () => void): string {
  const stack: unknown[] = [value],
    text: string[] = [];
  while (stack.length) {
    visit();
    const next = stack.pop();
    if (
      typeof next === "string" ||
      typeof next === "number" ||
      typeof next === "boolean"
    )
      text.push(String(next));
    else if (next && typeof next === "object") {
      const values = Array.isArray(next) ? next : Object.values(next);
      for (let i = values.length - 1; i >= 0; i--) stack.push(values[i]);
    }
  }
  return text.join("\n").toLowerCase();
}
