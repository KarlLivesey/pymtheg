// SPDX-License-Identifier: MIT
/**
 * One revision's architecture records as readers ask for them: a record by
 * ID, a record's edges out and in, the records of a name, or every record
 * and edge in index order. Readers ask the view, not the index's arrays, so
 * the native plan's records can later be read from the planning rows on
 * demand (through the one projection, plan-entity.ts) instead of being held
 * in memory for every read; each answer stays the index's.
 */
import type {
  ArchitectureIndex,
  Frozen,
  FrozenEdge,
  FrozenEntity,
  FrozenIndex,
} from "./schema.js";
import type { PlanContentListing, PlanListing } from "./plan-entity.js";

/** One native plan document's records, counted: each kind where it first
 * appears, and the identities its repeated records conflict on. Each is a
 * planning record whose ID is `plan:<its ID>` (or a conflict's). */
export interface NativeKinds {
  document: string;
  kinds: readonly { kind: string; count: number }[];
  conflicts: readonly string[];
}

/** A record or edge as a view gives it: read-only, since a view of a kept
 * index (`readStoreView`) lends the frozen records themselves. */
type Entity = FrozenEntity;
type Edge = FrozenEdge;

export interface ArchitectureView {
  readonly id: string;
  readonly documents: Frozen<ArchitectureIndex["documents"]>;
  readonly warnings: readonly string[];
  readonly measurements: Frozen<ArchitectureIndex["measurements"]>;
  /** Its native plan records are read from the planning rows
   * (`readStoreView`), which answer planning lookups directly. */
  readonly nativeRows?: boolean;
  /** The record with this ID (the first, as the index lists them). */
  entity(id: string): Entity | undefined;
  /** Every record with this ID, in index order: an ID the index lists more
   * than once (one crafted to equal a conflict's renamed ID) has several. */
  withId(id: string): readonly Entity[];
  /** `withId` of each of `ids`, read together. */
  withIdMany(ids: readonly string[]): ReadonlyMap<string, readonly Entity[]>;
  /** Records with these IDs, including conflicting definitions, in index
   * order. Only exact source IDs contribute outgoing edges. */
  recordsById(ids: ReadonlySet<string>): {
    entities: readonly Entity[];
    edges: readonly Edge[];
  };
  /** Every record, in index order. */
  entities(): Iterable<Entity>;
  /** The records whose ID is among `ids`, in index order (`entities`
   * filtered, duplicates included): a native record outside them is not
   * made. */
  entitiesWithIds(ids: ReadonlySet<string>): Iterable<Entity>;
  /** `entities`, a native planning record without the fields a listing
   * of records does not read (`PlanListing`): its hashes and search text
   * are not made. Any other record is as `entities` gives it. */
  listing(): Iterable<Frozen<PlanListing>>;
  /** `listing` with each native planning record's content hash
   * (`PlanContentListing`): what a comparison of revisions reads. */
  contentListing(): Iterable<Frozen<PlanContentListing>>;
  /** `withIdMany`, a native planning record as its content listing. */
  contentWithIdMany(
    ids: readonly string[],
  ): ReadonlyMap<string, readonly Frozen<PlanContentListing>[]>;
  /** Every record but the native plan's (all planning records), in index
   * order, for a view that reads those from where they are kept: a pass
   * that skips planning records need not read them. */
  residentEntities?(): Iterable<Entity>;
  /** `listing`, each native plan document's records counted by kind where
   * they stand (`NativeKinds`) instead of made: for a pass that only
   * counts them. */
  counted?(): Iterable<Frozen<PlanListing> | NativeKinds>;
  /** `edges` but the native records' (whose edges carry no binding), in
   * index order. */
  residentEdges?(): Iterable<Edge>;
  /** Every edge, in index order. */
  edges(): Iterable<Edge>;
  /** `edges` that do not resolve (`unresolved`), in index order: made
   * without the others when it can be. */
  unresolvedEdges?(): Iterable<Edge>;
  /** The edges whose target starts with `prefix`, in index order (`edges`
   * filtered): a native record's edges are made only when one does. */
  edgesWithTargetPrefix(prefix: string): readonly Edge[];
  /** The edges from this record, in index order. */
  edgesFrom(id: string): readonly Edge[];
  /** `edgesFrom` of each of `ids`, read together. */
  edgesFromMany(ids: readonly string[]): ReadonlyMap<string, readonly Edge[]>;
  /** The edges to this record, in index order. */
  edgesInto(id: string): readonly Edge[];
  /** The concatenation of edgesInto for each ID in the order asked. */
  edgesIntoMany(ids: readonly string[]): Iterable<Edge>;
  /** The records whose key (name) is `key`, in index order. */
  byKey(key: string): readonly Entity[];
  /** One document's records and edges (those whose `document` it is), in
   * index order, read together: only the records with an ID among `ids`
   * and the edges from them, when given. */
  inDocument(
    path: string,
    ids?: ReadonlySet<string>,
  ): {
    entities: readonly Entity[];
    edges: readonly Edge[];
  };
  /** Which of `ids` some record has (`withId` is not empty), asked
   * together. */
  present(ids: readonly string[]): ReadonlySet<string>;
}

/** A view of a whole index held in memory. Each lookup table is built on
 * its first use. */
export function indexView(index: FrozenIndex): ArchitectureView {
  let byId: Map<string, Entity[]> | undefined;
  let byKey: Map<string, Entity[]> | undefined;
  let from: Map<string, Edge[]> | undefined;
  let into: Map<string, Edge[]> | undefined;
  let entitiesIn: Map<string, Entity[]> | undefined;
  let edgesIn: Map<string, Edge[]> | undefined;
  const group = <T>(items: readonly T[], keyOf: (item: T) => string) => {
    const map = new Map<string, T[]>();
    for (const item of items) {
      const key = keyOf(item);
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return map;
  };
  const edgesInto = (id: string) =>
    (into ??= group(index.edges, (e) => e.to)).get(id) ?? [];
  return {
    id: index.id,
    documents: index.documents,
    warnings: index.warnings,
    measurements: index.measurements,
    entity: (id) => (byId ??= group(index.entities, (e) => e.id)).get(id)?.[0],
    withId: (id) => (byId ??= group(index.entities, (e) => e.id)).get(id) ?? [],
    withIdMany: (ids) => {
      byId ??= group(index.entities, (e) => e.id);
      return new Map(ids.map((id) => [id, byId!.get(id) ?? []]));
    },
    contentWithIdMany: (ids) => {
      byId ??= group(index.entities, (e) => e.id);
      return new Map(ids.map((id) => [id, byId!.get(id) ?? []]));
    },
    recordsById: (ids) => ({
      entities: index.entities.filter(
        (e) => ids.has(e.id) || (e.conflictOf && ids.has(e.conflictOf)),
      ),
      edges: index.edges.filter((e) => ids.has(e.from)),
    }),
    entities: () => index.entities,
    entitiesWithIds: (ids) => index.entities.filter((e) => ids.has(e.id)),
    listing: () => index.entities,
    contentListing: () => index.entities,
    edges: () => index.edges,
    edgesWithTargetPrefix: (prefix) =>
      index.edges.filter((e) => e.to.startsWith(prefix)),
    edgesFrom: (id) =>
      (from ??= group(index.edges, (e) => e.from)).get(id) ?? [],
    edgesFromMany: (ids) => {
      from ??= group(index.edges, (e) => e.from);
      return new Map(ids.map((id) => [id, from!.get(id) ?? []]));
    },
    edgesInto,
    *edgesIntoMany(ids) {
      for (const id of ids) yield* edgesInto(id);
    },
    byKey: (key) =>
      (byKey ??= group(index.entities, (e) => e.key)).get(key) ?? [],
    inDocument: (path, ids) => {
      const entities =
          (entitiesIn ??= group(index.entities, (e) => e.document)).get(path) ??
          [],
        edges =
          (edgesIn ??= group(index.edges, (e) => e.document)).get(path) ?? [];
      return ids
        ? {
            entities: entities.filter((e) => ids.has(e.id)),
            edges: edges.filter((e) => ids.has(e.from)),
          }
        : { entities, edges };
    },
    present: (ids) => {
      byId ??= group(index.entities, (e) => e.id);
      return new Set(ids.filter((id) => byId!.has(id)));
    },
  };
}

/** A reader's source as a view: a view as it is, an index viewed whole. */
export const asView = (
  source: FrozenIndex | ArchitectureView,
): ArchitectureView =>
  typeof (source as ArchitectureView).entity === "function"
    ? (source as ArchitectureView)
    : indexView(source as FrozenIndex);

/** The items of `items` that `keep` holds, a chunk at a time: a reader
 * asks a view about a chunk of records together (`withIdMany`,
 * `edgesFromMany`) rather than one at a time. */
export function* chunks<T>(
  items: Iterable<T>,
  keep: (item: T) => boolean = () => true,
  size = 256,
): Generator<T[]> {
  let chunk: T[] = [];
  for (const item of items)
    if (keep(item) && chunk.push(item) === size) {
      yield chunk;
      chunk = [];
    }
  if (chunk.length) yield chunk;
}
