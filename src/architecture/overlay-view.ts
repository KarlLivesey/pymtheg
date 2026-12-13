// SPDX-License-Identifier: MIT
/**
 * A revision's view (view.ts) from an index built without the native
 * plan's records (`indexResident`) and those records read where they are
 * kept (native-records.ts): each record is the index's projection of it
 * (`planEntity`, `planEdges`), placed where the index places it, under the
 * ID a conflict gives it, its edges resolved against every record. So every
 * answer is the whole index's, without the records held in memory.
 */
import { planEdges } from "./model-documents.js";
import type { ResidentIndex } from "./model.js";
import {
  nativeContentListing,
  nativeEntity,
  nativeKey,
  nativeListing,
  type NativeRecord,
  type NativeRecords,
} from "./native-records.js";
import { jsonReadable } from "./plan-rows.js";
import {
  inEdgeOrder,
  type ArchitectureEdge,
  type ArchitectureEntity,
  type FrozenEdge,
  type FrozenEntity,
} from "./schema.js";
import { indexView, type ArchitectureView } from "./view.js";

/** Where an entity or edge is in the whole index: a resident one by its
 * index here, a native one after its document's own (by document, position
 * and the edge's ordinal). Documents with no edges of their own between
 * them share a place among the edges. */
type At = [number, number, number, number];
const before = (a: At, b: At) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
const inOrder = <T>(placed: { value: T; at: At }[]) =>
  placed.sort((a, b) => before(a.at, b.at)).map((p) => p.value);

export function overlayView(
  resident: ResidentIndex,
  native: NativeRecords,
  /** The revision the view is of, when not the index's own ID, and
   * whether its native records are the planning rows (view.ts). */
  as: { id?: string; nativeRows?: true } = {},
): ArchitectureView {
  const base = indexView(resident.index);
  const { placement, edgePlacement, renamed } = resident;
  const order = new Map(native.paths.map((path, i) => [path, i]));
  const startsAt = (places: ReadonlyMap<string, number>) => {
    const starts = new Map<number, string[]>();
    for (const path of native.paths) {
      const at = places.get(path);
      if (at === undefined) continue;
      const list = starts.get(at);
      if (list) list.push(path);
      else starts.set(at, [path]);
    }
    return starts;
  };
  const entityStarts = startsAt(placement),
    edgeStarts = startsAt(edgePlacement);
  const entityOf = (r: NativeRecord) => nativeEntity(r, renamed);
  // Every record in index order: the resident ones as the index holds
  // them, each native document's records, made by `make`, where it is.
  // With `keep`, only the records whose ID it keeps (a native record's ID
  // read before it is made).
  function* placed<T>(
    make: (r: NativeRecord) => T,
    keep?: (id: string) => boolean,
  ) {
    const entities = resident.index.entities;
    for (let i = 0; i <= entities.length; i++) {
      for (const path of entityStarts.get(i) ?? [])
        for (const r of native.ofDocument(path))
          if (!keep || keep(idOf(r))) yield make(r);
      if (i < entities.length && (!keep || keep(entities[i]!.id)))
        yield entities[i]!;
    }
  }
  // A native record's ID is `plan:<its ID>` unless a conflict renamed it.
  const renamedTo = new Map<string, string[]>();
  for (const [key, { id }] of renamed) {
    const list = renamedTo.get(id);
    if (list) list.push(key);
    else renamedTo.set(id, [key]);
  }
  // The records a conflict gave each of `ids`, and those that declare it
  // (and kept it), read together; a record may declare another's conflict
  // ID.
  const conflictOfId = (id: string) => {
    const named = renamedTo.get(id);
    return named?.length ? renamed.get(named[0]!)!.conflictOf : undefined;
  };
  const declaredIds = (ids: Iterable<string>) => {
    const declared = new Set<string>();
    for (const id of ids) {
      const conflictOf = conflictOfId(id);
      if (conflictOf) declared.add(conflictOf.slice(5));
      if (id.startsWith("plan:")) declared.add(id.slice(5));
    }
    return [...declared];
  };
  const nativeWithIds = (ids: readonly string[]) => {
    const declared = declaredIds(ids);
    const found = declared.length
      ? native.withIds(declared)
      : new Map<string, readonly NativeRecord[]>();
    const of = (bare: string) => found.get(bare) ?? [];
    return new Map(
      ids.map((id) => {
        const named = renamedTo.get(id) ?? [];
        const conflictOf = conflictOfId(id);
        return [
          id,
          [
            ...(conflictOf
              ? of(conflictOf.slice(5)).filter((r) =>
                  named.includes(nativeKey(r)),
                )
              : []),
            ...(id.startsWith("plan:")
              ? of(id.slice(5)).filter((r) => !renamed.has(nativeKey(r)))
              : []),
          ],
        ] as const;
      }),
    );
  };
  // The identities each native document's renamed records conflict on.
  const conflictsIn = new Map<string, string[]>();
  for (const [key, { conflictOf }] of renamed) {
    const path = key.slice(0, key.lastIndexOf("\0"));
    const list = conflictsIn.get(path);
    if (list) list.push(conflictOf);
    else conflictsIn.set(path, [conflictOf]);
  }
  // How many native records a conflict renamed away from each ID.
  const renamedFrom = new Map<string, number>();
  for (const { conflictOf } of renamed.values())
    renamedFrom.set(conflictOf, (renamedFrom.get(conflictOf) ?? 0) + 1);
  // Which of `ids` some entity has (`withId` is not empty), asked of the
  // native records together: an ID a conflict gave a record, or `plan:<ID>`
  // when more records declare it than a conflict renamed.
  const existing = (ids: readonly string[]) => {
    const asked = [
      ...new Set(
        ids
          .filter(
            (id) =>
              id.startsWith("plan:") && !base.entity(id) && !renamedTo.has(id),
          )
          .map((id) => id.slice(5)),
      ),
    ];
    const declared = asked.length ? native.counts(asked) : new Map();
    return (id: string) =>
      !!base.entity(id) ||
      renamedTo.has(id) ||
      (id.startsWith("plan:") &&
        (declared.get(id.slice(5)) ?? 0) > (renamedFrom.get(id) ?? 0));
  };
  // A native record's entity ID, without its whole entity.
  const idOf = (r: NativeRecord) =>
    renamed.get(nativeKey(r))?.id ?? "plan:" + r.item.id;
  // The edges of `records`, their targets resolved together.
  const edgesOfAll = (records: readonly NativeRecord[]) => {
    const planned = records.map((r) => planEdges(r.item, r.path, r.position));
    const has = existing(planned.flat().map((e) => e.to));
    return records.map((r, i): ArchitectureEdge[] => {
      const from = idOf(r);
      // In the schema's field order, as a stored index is read: an answer
      // sending an edge is the same text from either view.
      return planned[i]!.map((e) =>
        inEdgeOrder({ from, ...e, unresolved: !has(e.to) }),
      );
    });
  };
  const edgesOf = (r: NativeRecord) => edgesOfAll([r])[0]!;
  // Resident entities and edges by their index here.
  let entityIndex: Map<FrozenEntity, number> | undefined;
  let edgeIndex: Map<FrozenEdge, number> | undefined;
  const residentEntities = (list: readonly FrozenEntity[]) => {
    if (!list.length) return [];
    entityIndex ??= new Map(resident.index.entities.map((e, i) => [e, i]));
    return list.map((value) => ({
      value,
      at: [entityIndex!.get(value)!, 0, 0, 0] as At,
    }));
  };
  const residentEdges = (list: readonly FrozenEdge[]) => {
    if (!list.length) return [];
    edgeIndex ??= new Map(resident.index.edges.map((e, i) => [e, i]));
    return list.map((value) => ({
      value,
      at: [edgeIndex!.get(value)!, 0, 0, 0] as At,
    }));
  };
  const nativeEntities = <T = ArchitectureEntity>(
    list: readonly NativeRecord[],
    make: (r: NativeRecord) => T = entityOf as (r: NativeRecord) => T,
  ) =>
    list.map((r) => ({
      value: make(r),
      at: [
        placement.get(r.path)! - 0.5,
        order.get(r.path)!,
        r.position,
        0,
      ] as At,
    }));
  const nativeEdges = (
    list: readonly { record: NativeRecord; edge: number }[],
    edgesFor: (r: NativeRecord) => readonly ArchitectureEdge[] = edgesOf,
  ) =>
    list.map(({ record: r, edge }) => ({
      value: edgesFor(r)[edge]!,
      at: [
        edgePlacement.get(r.path)! - 0.5,
        order.get(r.path)!,
        r.position,
        edge,
      ] as At,
    }));
  // The records of each of `ids`, a native one made by `make`.
  const withIdManyOf = <T>(
    ids: readonly string[],
    make: (r: NativeRecord) => T,
  ) => {
    const natives = nativeWithIds(ids);
    return new Map(
      ids.map((id) => [
        id,
        inOrder<T | FrozenEntity>([
          ...residentEntities(base.withId(id)),
          ...nativeEntities(natives.get(id)!, make),
        ]),
      ]),
    );
  };
  const withIdMany = (ids: readonly string[]) => withIdManyOf(ids, entityOf);
  const contentOf = (r: NativeRecord) => nativeContentListing(r, renamed);
  const withId = (id: string) => withIdMany([id]).get(id)!;
  // The native records' edges read together: their targets resolved in
  // one pass (`edgesOfAll`).
  const edgesFromMany = (ids: readonly string[]) => {
    const natives = nativeWithIds(ids);
    const records = [...new Set([...natives.values()].flat())];
    const lists = edgesOfAll(records);
    const edgesOfRecord = new Map(records.map((r, i) => [r, lists[i]!]));
    return new Map(
      ids.map((id) => [
        id,
        inOrder([
          ...residentEdges(base.edgesFrom(id)),
          ...nativeEdges(
            natives
              .get(id)!
              .flatMap((record) =>
                edgesOfRecord.get(record)!.map((_, edge) => ({ record, edge })),
              ),
            (r) => edgesOfRecord.get(r)!,
          ),
        ]),
      ]),
    );
  };
  // Place the requested rows among the resident records in index order.
  // A conflicting definition may be shown without its outgoing edges.
  const combine = (
    own: ReturnType<ArchitectureView["recordsById"]>,
    records: readonly NativeRecord[],
    sources = records,
  ) => {
    const lists = edgesOfAll(sources);
    return {
      entities: inOrder([
        ...residentEntities(own.entities),
        ...nativeEntities(records),
      ]),
      edges: inOrder([
        ...residentEdges(own.edges),
        ...sources.flatMap((r, k) =>
          lists[k]!.map((value, edge) => ({
            value,
            at: [
              edgePlacement.get(r.path)! - 0.5,
              order.get(r.path)!,
              r.position,
              edge,
            ] as At,
          })),
        ),
      ]),
    };
  };
  const edgesInto = (id: string) => {
    const edges = base.edgesInto(id);
    if (!native.paths.length) return edges;
    const links = native.linksInto(id);
    return links.length
      ? inOrder([...residentEdges(edges), ...nativeEdges(links)])
      : edges;
  };
  // Counted over every native record: only when asked for.
  let measurements: ArchitectureView["measurements"] | undefined;
  return {
    id: as.id ?? base.id,
    ...(as.nativeRows ? { nativeRows: as.nativeRows } : {}),
    documents: base.documents,
    warnings: base.warnings,
    get measurements() {
      return (measurements ??= {
        ...base.measurements,
        entities: base.measurements.entities + native.count(),
        edges: base.measurements.edges + native.edgeCount(),
        indexVisits: base.measurements.indexVisits + native.visits(),
      });
    },
    entity: (id) => withId(id)[0],
    withId,
    withIdMany,
    recordsById: (ids) => {
      // A row can match by the ID it declared or the one a conflict gave
      // it. Fetch each declaration once even when both IDs were requested.
      const declared = declaredIds(ids);
      const records = declared.length
        ? [...native.withIds(declared).values()]
            .flat()
            .filter((r) => ids.has("plan:" + r.item.id) || ids.has(idOf(r)))
        : [];
      return combine(
        base.recordsById(ids),
        records,
        records.filter((r) => ids.has(idOf(r))),
      );
    },
    entities: () => placed(entityOf),
    entitiesWithIds(ids) {
      if (!ids.size) return [];
      // Evidence usually asks for just a few targets. Read their declared
      // IDs together, then check the IDs they kept after conflict resolution.
      // Stream large selections and IDs SQLite could read differently.
      const declared = ids.size <= 256 ? declaredIds(ids) : undefined;
      if (
        !declared ||
        declared.some((id) => !jsonReadable(id) || id.includes("\0"))
      )
        return placed(entityOf, (id) => ids.has(id));
      const own = base.entitiesWithIds(ids);
      if (!declared.length || !native.paths.length) return own;
      const records = [...native.withIds(declared).values()]
        .flat()
        .filter((r) => ids.has(idOf(r)));
      if (!records.length) return own;
      return inOrder([
        ...residentEntities([...own]),
        ...nativeEntities(records),
      ]);
    },
    listing: () => placed((r) => nativeListing(r, renamed)),
    contentListing: () => placed(contentOf),
    contentWithIdMany: (ids) => withIdManyOf(ids, contentOf),
    residentEntities: () => resident.index.entities,
    counted: function* () {
      const entities = resident.index.entities;
      for (let i = 0; i <= entities.length; i++) {
        for (const path of entityStarts.get(i) ?? [])
          yield {
            document: path,
            kinds: native.kindsOf(path),
            conflicts: conflictsIn.get(path) ?? [],
          };
        if (i < entities.length) yield entities[i]!;
      }
    },
    residentEdges: () => resident.index.edges,
    // Only the native records whose edges may not resolve are made (every
    // record's, when an ID SQLite would read otherwise is asked about).
    unresolvedEdges: function* () {
      const known = [
        ...resident.index.entities.map((e) => e.id),
        ...renamedTo.keys(),
      ];
      const conflicted = [...renamedFrom.keys()];
      const some = [...known, ...conflicted].every(jsonReadable)
        ? (path: string) => native.linkingOutside(path, known, conflicted)
        : (path: string) => [...native.ofDocument(path)];
      const edges = resident.index.edges;
      for (let i = 0; i <= edges.length; i++) {
        for (const path of edgeStarts.get(i) ?? [])
          for (const list of edgesOfAll(some(path)))
            for (const e of list) if (e.unresolved) yield e;
        if (i < edges.length && edges[i]!.unresolved) yield edges[i]!;
      }
    },
    edges: function* () {
      const edges = resident.index.edges;
      for (let i = 0; i <= edges.length; i++) {
        for (const path of edgeStarts.get(i) ?? [])
          for (const list of edgesOfAll([...native.ofDocument(path)]))
            yield* list;
        if (i < edges.length) yield edges[i]!;
      }
    },
    edgesWithTargetPrefix: (prefix) => {
      const records = native.withTargetPrefix(prefix);
      const lists = edgesOfAll(records);
      return inOrder([
        ...residentEdges(
          resident.index.edges.filter((e) => e.to.startsWith(prefix)),
        ),
        ...records.flatMap((r, k) =>
          lists[k]!.flatMap((value, edge) =>
            value.to.startsWith(prefix)
              ? [
                  {
                    value,
                    at: [
                      edgePlacement.get(r.path)! - 0.5,
                      order.get(r.path)!,
                      r.position,
                      edge,
                    ] as At,
                  },
                ]
              : [],
          ),
        ),
      ]);
    },
    edgesFrom: (id) => edgesFromMany([id]).get(id)!,
    edgesFromMany,
    edgesInto,
    *edgesIntoMany(ids) {
      const candidates =
        native.paths.length && ids.length > 1
          ? native.linkedTargets(ids)
          : null;
      for (const id of ids) {
        if (candidates && !candidates.has(id)) yield* base.edgesInto(id);
        else yield* edgesInto(id);
      }
    },
    byKey: (key) =>
      inOrder([
        ...residentEntities(base.byKey(key)),
        ...nativeEntities(native.withTitle(key)),
      ]),
    inDocument: (path, ids) => {
      const own = base.inDocument(path, ids);
      // The native records asked for: those declaring `plan:<ID>` or
      // renamed to one of `ids`, read by the IDs they declare.
      const declared = ids && declaredIds(ids);
      const records = !order.has(path)
        ? []
        : declared
          ? native.inDocument(path, declared).filter((r) => ids.has(idOf(r)))
          : [...native.ofDocument(path)];
      return combine(own, records);
    },
    present: (ids) => {
      const has = existing(ids);
      return new Set(ids.filter(has));
    },
  };
}
