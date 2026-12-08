// SPDX-License-Identifier: MIT
/**
 * The recorded-history records a save changes (recorded-history.ts), found
 * from the documents it changed rather than from every record of both
 * revisions: the answer `recordChanges` gives for the two whole indexes.
 *
 * A record belongs to a document and an ID: an entity's key is its document
 * and ID, a link's starts with its document and the ID it is from. So the
 * records of one (document, ID) are the entities with that ID in that
 * document and the edges from that ID in that document (an edge's ordinal
 * counts among those alone). Those of a (document, ID) the save cannot have
 * touched are the same in both revisions. It may have touched:
 * - every resident one (the documents other than the native plan's, and
 *   what the index derives: owners, foreign links resolved by name): few,
 *   so all are read;
 * - the records of the native pages it changed, on either side;
 * - every native record a conflict renames, on either side (its ID, and so
 *   its entity and edges, follows the conflict);
 * - edges into an ID that one revision has and the other has not (whether
 *   an edge resolves follows its target): the candidates are the IDs above,
 *   resident or native, since an ID comes or goes only with its records.
 */
import type { ResidentIndex } from "./model.js";
import { nativeEntity, type NativeRecords } from "./native-records.js";
import type { ArchitectureEdge, ArchitectureEntity } from "./schema.js";
import type { ArchitectureView } from "./view.js";
import {
  recordChanges,
  recordsOf,
  type IndexRecords,
} from "../storage/recorded-history.js";

/** One revision: its view (overlay-view.ts) and what it was made from. */
export interface RecordSide {
  view: ArchitectureView;
  resident: ResidentIndex;
  native: NativeRecords;
}

/** The entities and edges of the (document, ID)s a save can have touched,
 * on one side, in the order of those pairs and each pair's in index order. */
export interface AffectedRecords {
  entities: ArchitectureEntity[];
  edges: ArchitectureEdge[];
}

/** `recordChanges` of `head` and `next`, whose documents differ in
 * `changed` (paths edited, added or removed) alone. */
export function indexRecordChanges(
  head: RecordSide,
  next: RecordSide,
  changed: ReadonlySet<string>,
  affected = affectedRecords(head, next, changed),
): { changed: IndexRecords; gone: [string, string][] } {
  return recordChanges(
    recordsOf(
      head.view.documents,
      affected.before.entities,
      affected.before.edges,
    ),
    recordsOf(
      next.view.documents,
      affected.after.entities,
      affected.after.edges,
    ),
  );
}

/** The records of every (document, ID) the save from `head` to `next` can
 * have touched, on each side: outside them the two are the same. */
export function affectedRecords(
  head: RecordSide,
  next: RecordSide,
  changed: ReadonlySet<string>,
): { before: AffectedRecords; after: AffectedRecords } {
  const units = new Map<string, [string, string]>();
  const touch = (document: string, id: string) =>
    units.set(JSON.stringify([document, id]), [document, id]);
  // IDs that may have come or gone.
  const candidates = new Set<string>();
  for (const side of [head, next]) {
    for (const e of side.resident.index.entities) {
      touch(e.document, e.id);
      candidates.add(e.id);
    }
    for (const e of side.resident.index.edges) touch(e.document, e.from);
    for (const path of side.native.paths) {
      if (!changed.has(path)) continue;
      for (const r of side.native.ofDocument(path)) {
        const id = nativeEntity(r, side.resident.renamed).id;
        touch(path, id);
        candidates.add(id).add("plan:" + r.item.id);
      }
    }
    for (const [key, { id, conflictOf }] of side.resident.renamed) {
      const path = key.slice(0, key.indexOf("\0"));
      // Named by its conflict on one side, by its own ID on the other.
      touch(path, id);
      touch(path, conflictOf);
      candidates.add(id).add(conflictOf);
    }
  }
  const asked = [...candidates];
  const [had, has] = [head.view.present(asked), next.view.present(asked)];
  for (const id of asked)
    if (had.has(id) !== has.has(id))
      for (const side of [head, next])
        for (const e of side.view.edgesInto(id)) touch(e.document, e.from);
  // Read a document at a time: the pairs of each document together.
  const byDocument = new Map<string, Set<string>>();
  for (const [document, id] of units.values()) {
    const ids = byDocument.get(document);
    if (ids) ids.add(id);
    else byDocument.set(document, new Set([id]));
  }
  const recordsOfUnits = ({ view }: RecordSide): AffectedRecords => {
    const entities: ArchitectureEntity[] = [];
    const edges: ArchitectureEdge[] = [];
    for (const [document, ids] of byDocument) {
      const held = view.inDocument(document, ids);
      entities.push(...held.entities);
      edges.push(...held.edges);
    }
    return { entities, edges };
  };
  return { before: recordsOfUnits(head), after: recordsOfUnits(next) };
}
