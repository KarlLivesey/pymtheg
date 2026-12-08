// SPDX-License-Identifier: MIT
/**
 * The native plan's records as the index would hold them, read where they
 * are kept instead of held in the index: for an index built without them
 * (`indexResident`), which a view composes with them (overlay-view.ts).
 * Here from the documents themselves; the planning rows give the same
 * answers for the active revision.
 */
import { parseArchitectureJson } from "./json.js";
import { planEdges, planVisits } from "./model-documents.js";
import { planEntity } from "./plan-entity.js";
import {
  planSchema,
  type ArchitectureEntity,
  type PlanItem,
} from "./schema.js";
import type { ArchitectureDocument } from "./schema.js";

/** One native record: its document, its position there, the record. */
export interface NativeRecord {
  path: string;
  position: number;
  item: PlanItem;
}

export interface NativeRecords {
  /** The native documents whose records this holds, in index order. */
  readonly paths: readonly string[];
  /** One document's records, in position order. */
  ofDocument(path: string): Iterable<NativeRecord>;
  /** The records whose ID is `id` (`R1`), in document and position order. */
  withId(id: string): readonly NativeRecord[];
  /** The records whose title is `title`, in document and position order. */
  withTitle(title: string): readonly NativeRecord[];
  /** IDs more than one native record has. */
  repeated(): Iterable<string>;
  /** Every owner a native record names. */
  owners(): Iterable<string>;
  /** How many native records there are. */
  count(): number;
  /** How many edges they have (`planEdges`). */
  edgeCount(): number;
  /** The index visits they cost (`planVisits`). */
  visits(): number;
  /** The records with an edge to `target` (a link or their parent), each
   * with that edge's ordinal among the record's edges. */
  linksInto(target: string): readonly { record: NativeRecord; edge: number }[];
}

/** A native record's entity, as the index projects it, under the ID a
 * conflict gave it (`ResidentIndex.renamed`). */
export function nativeEntity(
  r: NativeRecord,
  renamed: ReadonlyMap<string, { id: string; conflictOf: string }>,
): ArchitectureEntity {
  const entity = planEntity(r.item, r.path, r.position);
  const conflict = renamed.get(nativeKey(r));
  return conflict ? { ...entity, ...conflict } : entity;
}
/** A native record's key in `ResidentIndex.renamed`. */
export const nativeKey = (r: Pick<NativeRecord, "path" | "position">) =>
  `${r.path}\0${r.position}`;

/** The plan documents among `documents` whose paths are `paths`, read whole:
 * each that is a plan (as `indexPlan` reads one) holds its records. A path
 * that is not a plan is left out (the index keeps it as it is). */
export function nativeRecordsOfDocuments(
  documents: readonly ArchitectureDocument[],
  paths: ReadonlySet<string>,
): NativeRecords {
  const byPath = new Map<string, NativeRecord[]>();
  for (const d of documents) {
    if (!paths.has(d.path)) continue;
    // Read as the index reads a JSON document (model-fragment.ts).
    let raw: unknown;
    try {
      raw = parseArchitectureJson(d.text).value;
    } catch {
      continue;
    }
    const plan = planSchema.safeParse(raw);
    if (!plan.success) continue;
    byPath.set(
      d.path,
      plan.data.items.map((item, position) => ({
        path: d.path,
        position,
        item,
      })),
    );
  }
  const all = [...byPath.values()].flat();
  const group = (key: (r: NativeRecord) => string) => {
    const map = new Map<string, NativeRecord[]>();
    for (const r of all) {
      const list = map.get(key(r));
      if (list) list.push(r);
      else map.set(key(r), [r]);
    }
    return map;
  };
  const ids = group((r) => r.item.id),
    titles = group((r) => r.item.title);
  const into = new Map<string, { record: NativeRecord; edge: number }[]>();
  let edgeCount = 0,
    visits = 0;
  for (const record of all) {
    visits += planVisits(record.item);
    planEdges(record.item, record.path, record.position).forEach((e, edge) => {
      edgeCount++;
      const list = into.get(e.to);
      if (list) list.push({ record, edge });
      else into.set(e.to, [{ record, edge }]);
    });
  }
  return {
    paths: [...byPath.keys()],
    ofDocument: (path) => byPath.get(path) ?? [],
    withId: (id) => ids.get(id) ?? [],
    withTitle: (title) => titles.get(title) ?? [],
    repeated: () =>
      [...ids].filter(([, list]) => list.length > 1).map(([id]) => id),
    owners: () => new Set(all.map((r) => r.item.owner)),
    count: () => all.length,
    edgeCount: () => edgeCount,
    visits: () => visits,
    linksInto: (target) => into.get(target) ?? [],
  };
}
