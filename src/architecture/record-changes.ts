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
import type { FrozenEdge, FrozenEntity } from "./schema.js";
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
  entities: FrozenEntity[];
  edges: FrozenEdge[];
}

/** Both sides' affected records, and those of them in the documents whose
 * affected records are not all the same on both sides. */
export interface AffectedSides {
  before: AffectedRecords;
  after: AffectedRecords;
  differing: { before: AffectedRecords; after: AffectedRecords };
}

/** The two lists hold the same values in the same order: the very strings
 * and nested values (an unchanged document's records are copies of one
 * kept result, index-cache.ts), so their digests are the same. */
function same(a: readonly object[], b: readonly object[]) {
  return (
    a.length === b.length &&
    a.every((was, i) => {
      const now = b[i] as Record<string, unknown>;
      const fields = Object.entries(was);
      return (
        fields.length === Object.keys(now).length &&
        fields.every(([field, value]) => value === now[field])
      );
    })
  );
}

/** `recordChanges` of `head` and `next`, whose documents differ in
 * `changed` (paths edited, added or removed) alone. */
export function indexRecordChanges(
  head: RecordSide,
  next: RecordSide,
  changed: ReadonlySet<string>,
  affected = affectedRecords(head, next, changed),
): { changed: IndexRecords; gone: [string, string][] } {
  // A record's key names its document, so documents whose records are the
  // same on both sides change none: only the others' are digested.
  const { before, after } = affected.differing;
  return recordChanges(
    recordsOf(head.view.documents, before.entities, before.edges),
    recordsOf(next.view.documents, after.entities, after.edges),
  );
}

/** The records of every (document, ID) the save from `head` to `next` can
 * have touched, on each side: outside them the two are the same. */
export function affectedRecords(
  head: RecordSide,
  next: RecordSide,
  changed: ReadonlySet<string>,
): AffectedSides {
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
  const moved = asked.filter((id) => had.has(id) !== has.has(id));
  // Each side's edges into them read together: most new records have none.
  const into = [head, next].map((side) => {
    const edges = new Map<string, FrozenEdge[]>();
    for (const e of side.view.edgesIntoMany(moved)) {
      const list = edges.get(e.to);
      if (list) list.push(e);
      else edges.set(e.to, [e]);
    }
    return edges;
  });
  for (const id of moved)
    for (const edges of into)
      for (const e of edges.get(id) ?? []) touch(e.document, e.from);
  // Read a document at a time: the pairs of each document together.
  const byDocument = new Map<string, Set<string>>();
  for (const [document, id] of units.values()) {
    const ids = byDocument.get(document);
    if (ids) ids.add(id);
    else byDocument.set(document, new Set([id]));
  }
  const none = (): AffectedRecords => ({ entities: [], edges: [] });
  const sides: AffectedSides = {
    before: none(),
    after: none(),
    differing: { before: none(), after: none() },
  };
  const add = (
    to: AffectedRecords,
    held: ReturnType<ArchitectureView["inDocument"]>,
  ) => {
    for (const e of held.entities) to.entities.push(e);
    for (const e of held.edges) to.edges.push(e);
  };
  for (const [document, ids] of byDocument) {
    const was = head.view.inDocument(document, ids),
      now = next.view.inDocument(document, ids);
    add(sides.before, was);
    add(sides.after, now);
    if (same(was.entities, now.entities) && same(was.edges, now.edges))
      continue;
    add(sides.differing.before, was);
    add(sides.differing.after, now);
  }
  return sides;
}
