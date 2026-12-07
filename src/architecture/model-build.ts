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
  }[];
  /** Catalogue identities defined once in each of several documents. */
  sharedAcrossDocuments: Set<string>;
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

/** The definition a reference in `document` names: the single one in that
 * document, else the single unconflicted one in the project. */
export function chooseDefinition(
  definitions: readonly ArchitectureEntity[] | undefined,
  document: string,
): ArchitectureEntity | undefined {
  if (!definitions) return undefined;
  const local = definitions.filter((d) => d.document === document);
  if (local.length) return local.length === 1 ? local[0] : undefined;
  return definitions.length === 1 && !definitions[0]!.conflictOf
    ? definitions[0]
    : undefined;
}

export function addEntity(
  build: ArchitectureBuild,
  entity: ArchitectureEntity,
): ArchitectureEntity {
  build.entities.push(entity);
  const bucket = build.buckets.get(entity.id) ?? [];
  bucket.push(entity);
  build.buckets.set(entity.id, bucket);
  return entity;
}

export function addTypeName(
  build: ArchitectureBuild,
  name: string,
  entity: ArchitectureEntity,
): void {
  const group = build.typeNames.get(name) ?? [];
  group.push(entity);
  build.typeNames.set(name, group);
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
