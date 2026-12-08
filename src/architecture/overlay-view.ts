// SPDX-License-Identifier: MIT
/**
 * A revision's view (view.ts) from an index built without the native
 * plan's records (`indexResident`) and those records read where they are
 * kept (native-records.ts): each record is the index's projection of it
 * (`planEntity`), placed where the index places it, under the ID a
 * conflict gives it. So every answer is the whole index's, without the
 * records held in memory.
 *
 * Records' edges are the whole index's only once they are read here too;
 * until then this view answers records, not their edges.
 */
import type { ResidentIndex } from "./model.js";
import type { NativeRecord, NativeRecords } from "./native-records.js";
import { planEntity } from "./plan-entity.js";
import type { ArchitectureEntity } from "./schema.js";
import { indexView, type ArchitectureView } from "./view.js";

export function overlayView(
  resident: ResidentIndex,
  native: NativeRecords,
): ArchitectureView {
  const base = indexView(resident.index);
  const { placement, renamed } = resident;
  const startsAt = new Map([...placement].map(([path, at]) => [at, path]));
  const projected = (r: NativeRecord): ArchitectureEntity => {
    const entity = planEntity(r.item, r.path, r.position);
    const conflict = renamed.get(`${r.path}\0${r.position}`);
    return conflict ? { ...entity, ...conflict } : entity;
  };
  // Where each entity is in the whole index: a resident one by its index
  // here, a native one after its document's own entities.
  type Placed = { entity: ArchitectureEntity; at: [number, number] };
  let indexOf: Map<ArchitectureEntity, number> | undefined;
  const residentPlaced = (list: readonly ArchitectureEntity[]): Placed[] => {
    indexOf ??= new Map(resident.index.entities.map((e, i) => [e, i]));
    return list.map((entity) => ({ entity, at: [indexOf!.get(entity)!, 0] }));
  };
  const nativePlaced = (list: readonly NativeRecord[]): Placed[] =>
    list.map((r) => ({
      entity: projected(r),
      at: [placement.get(r.path)! - 0.5, r.position],
    }));
  const inOrder = (placed: Placed[]) =>
    placed
      .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
      .map((p) => p.entity);
  // A native record's ID is `plan:<its ID>` unless a conflict renamed it.
  const renamedTo = new Map<string, string[]>();
  for (const [at, { id }] of renamed) {
    const list = renamedTo.get(id);
    if (list) list.push(at);
    else renamedTo.set(id, [at]);
  }
  // The records a conflict gave this ID, and those that declare it (and
  // kept it); a record may declare another's conflict ID.
  const nativeWithId = (id: string): NativeRecord[] => {
    const named = renamedTo.get(id) ?? [];
    const conflictOf = named.length
      ? renamed.get(named[0]!)!.conflictOf
      : undefined;
    return [
      ...(conflictOf
        ? native
            .withId(conflictOf.slice(5))
            .filter((r) => named.includes(`${r.path}\0${r.position}`))
        : []),
      ...(id.startsWith("plan:")
        ? native
            .withId(id.slice(5))
            .filter((r) => !renamed.has(`${r.path}\0${r.position}`))
        : []),
    ];
  };
  const withId = (id: string) =>
    inOrder([
      ...residentPlaced(base.withId(id)),
      ...nativePlaced(nativeWithId(id)),
    ]);
  return {
    id: base.id,
    documents: base.documents,
    warnings: base.warnings,
    measurements: {
      ...base.measurements,
      entities: base.measurements.entities + native.count(),
    },
    entity: (id) => withId(id)[0],
    withId,
    entities: function* () {
      const entities = resident.index.entities;
      for (let i = 0; i <= entities.length; i++) {
        const path = startsAt.get(i);
        if (path !== undefined)
          for (const r of native.ofDocument(path)) yield projected(r);
        if (i < entities.length) yield entities[i]!;
      }
    },
    edges: () => base.edges(),
    edgesFrom: (id) => base.edgesFrom(id),
    edgesInto: (id) => base.edgesInto(id),
    byKey: (key) =>
      inOrder([
        ...residentPlaced(base.byKey(key)),
        ...nativePlaced(native.withTitle(key)),
      ]),
  };
}
