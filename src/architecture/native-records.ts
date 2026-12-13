// SPDX-License-Identifier: MIT
/**
 * The native plan's records as the index would hold them, read where they
 * are kept instead of held in the index: for an index built without them
 * (`indexResident`), which a view composes with them (overlay-view.ts).
 * Here from the documents themselves; the planning rows give the same
 * answers for the active revision.
 */
import { parseArchitectureJson } from "./json.js";
import { remember, type IndexCache } from "./index-cache.js";
import { documentHash } from "./stored-document.js";
import { hash } from "../shared/identity.js";
import { planEdges, planVisits } from "./model-documents.js";
import {
  planContentListing,
  planEntity,
  planListing,
  type PlanContentListing,
  type PlanListing,
} from "./plan-entity.js";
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
  /** What indexing one of these documents takes from its text besides its
   * records: the content hash it was read at and how many of its numbers
   * the index keeps as literals; none when it was not read as a plan. */
  planFacts(path: string): { hash: string; exactNumbers: number } | undefined;
  /** One document's records whose ID is among `ids` (`R1`), in position
   * order. */
  inDocument(path: string, ids: readonly string[]): readonly NativeRecord[];
  /** The records whose ID is `id` (`R1`), in document and position order. */
  withId(id: string): readonly NativeRecord[];
  /** `withId` of each of `ids`, read together; an ID no record has is
   * left out. */
  withIds(ids: readonly string[]): ReadonlyMap<string, readonly NativeRecord[]>;
  /** The records whose ID is longer than `bytes` in UTF-8, in document and
   * position order. */
  withLongId(bytes: number): readonly NativeRecord[];
  /** How many records have each of `ids` (`R1`), read together; an ID no
   * record has is left out. */
  counts(ids: readonly string[]): ReadonlyMap<string, number>;
  /** The records whose title is `title`, in document and position order. */
  withTitle(title: string): readonly NativeRecord[];
  /** IDs more than one native record has. */
  repeated(): Iterable<string>;
  /** Every owner a native record names. */
  owners(): Iterable<string>;
  /** How many native records there are. */
  count(): number;
  /** One document's records counted by kind, each kind where it first
   * appears (in position order). */
  kindsOf(path: string): readonly { kind: string; count: number }[];
  /** How many edges they have (`planEdges`). */
  edgeCount(): number;
  /** The index visits they cost (`planVisits`). */
  visits(): number;
  /** The records with an edge to `target` (a link or their parent), each
   * with that edge's ordinal among the record's edges. */
  linksInto(target: string): readonly { record: NativeRecord; edge: number }[];
  /** Candidates among these targets with a link or parent pointing to them.
   * Only an absent candidate rules out a linksInto lookup. */
  linkedTargets(targets: readonly string[]): ReadonlySet<string>;
  /** The records with an edge (a link or their parent) whose target starts
   * with `prefix`, in document and position order. */
  withTargetPrefix(prefix: string): readonly NativeRecord[];
  /** One document's records, in position order, with an edge (a link or
   * their parent) whose target may not resolve: not among `known` and not
   * a native record's ID (`plan:<ID>`) unless among `conflicted`. Every
   * record with such an edge is among them; others may be too. */
  linkingOutside(
    path: string,
    known: readonly string[],
    conflicted: readonly string[],
  ): readonly NativeRecord[];
  /** Every record ID, when this holds few records (a save's changed pages);
   * absent for the rows. */
  ids?(): Iterable<string>;
}

/** The records of `changed` (a save's changed pages, read whole) over those
 * of `unchanged` (the rest, from the rows), for the documents `paths` in
 * index order. */
export function mergeNative(
  unchanged: NativeRecords,
  changed: NativeRecords,
  paths: readonly string[],
): NativeRecords {
  const order = new Map(paths.map((path, i) => [path, i]));
  const holder = new Map<string, NativeRecords>();
  for (const path of unchanged.paths) holder.set(path, unchanged);
  for (const path of changed.paths) holder.set(path, changed);
  const sorted = <T extends { path: string; position: number }>(list: T[]) =>
    list.sort(
      (a, b) =>
        order.get(a.path)! - order.get(b.path)! || a.position - b.position,
    );
  const both = <T>(read: (part: NativeRecords) => readonly T[]) => [
    ...read(unchanged),
    ...read(changed),
  ];
  const withId = (id: string) => sorted(both((part) => part.withId(id)));
  const withIds = (ids: readonly string[]) => {
    const [a, b] = [unchanged.withIds(ids), changed.withIds(ids)];
    const found = new Map<string, readonly NativeRecord[]>();
    for (const id of ids) {
      const list = sorted([...(a.get(id) ?? []), ...(b.get(id) ?? [])]);
      if (list.length) found.set(id, list);
    }
    return found;
  };
  return {
    paths: paths.filter((path) => holder.has(path)),
    ofDocument: (path) => holder.get(path)?.ofDocument(path) ?? [],
    planFacts: (path) => holder.get(path)?.planFacts(path),
    inDocument: (path, ids) => holder.get(path)?.inDocument(path, ids) ?? [],
    withId,
    withIds,
    withLongId: (bytes) => sorted(both((part) => part.withLongId(bytes))),
    counts: (ids) => {
      const found = new Map(unchanged.counts(ids));
      for (const [id, n] of changed.counts(ids))
        found.set(id, (found.get(id) ?? 0) + n);
      return found;
    },
    withTitle: (title) => sorted(both((part) => part.withTitle(title))),
    repeated: () => {
      const candidates = [
        ...new Set([
          ...unchanged.repeated(),
          ...changed.repeated(),
          ...(changed.ids?.() ?? []),
        ]),
      ];
      const [a, b] = [unchanged.counts(candidates), changed.counts(candidates)];
      return candidates.filter((id) => (a.get(id) ?? 0) + (b.get(id) ?? 0) > 1);
    },
    owners: () => new Set([...unchanged.owners(), ...changed.owners()]),
    count: () => unchanged.count() + changed.count(),
    kindsOf: (path) => holder.get(path)?.kindsOf(path) ?? [],
    linkingOutside: (path, known, conflicted) =>
      holder.get(path)?.linkingOutside(path, known, conflicted) ?? [],
    edgeCount: () => unchanged.edgeCount() + changed.edgeCount(),
    visits: () => unchanged.visits() + changed.visits(),
    withTargetPrefix: (prefix) =>
      sorted(both((part) => part.withTargetPrefix(prefix))),
    linkedTargets: (ids) =>
      new Set([...unchanged.linkedTargets(ids), ...changed.linkedTargets(ids)]),
    linksInto: (target) =>
      both((part) => part.linksInto(target)).sort(
        (a, b) =>
          order.get(a.record.path)! - order.get(b.record.path)! ||
          a.record.position - b.record.position ||
          a.edge - b.edge,
      ),
  };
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
/** `nativeEntity` without its hashes and search text (`planListing`). */
export function nativeListing(
  r: NativeRecord,
  renamed: ReadonlyMap<string, { id: string; conflictOf: string }>,
): PlanListing {
  const listing = planListing(r.item, r.path, r.position);
  const conflict = renamed.get(nativeKey(r));
  return conflict ? { ...listing, ...conflict } : listing;
}
/** `nativeEntity` with only its content hash besides its listing
 * (`planContentListing`). */
export function nativeContentListing(
  r: NativeRecord,
  renamed: ReadonlyMap<string, { id: string; conflictOf: string }>,
): PlanContentListing {
  const listing = planContentListing(r.item, r.path, r.position);
  const conflict = renamed.get(nativeKey(r));
  return conflict ? { ...listing, ...conflict } : listing;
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
  pages?: IndexCache,
): NativeRecords {
  const byPath = new Map<string, NativeRecord[]>();
  const facts = new Map<string, { hash: string; exactNumbers: number }>();
  for (const d of documents) {
    if (!paths.has(d.path)) continue;
    // Pages shared by consecutive revisions have the same verified text.
    // Keep parsed items for the evidence walk only, never a mutable edit.
    const page = pages
      ? remember(pages, documentHash(undefined, d), () => readPage(d))
      : readPage(d);
    if (!page) continue;
    facts.set(d.path, page.facts);
    byPath.set(
      d.path,
      page.items.map((item, position) => ({ path: d.path, position, item })),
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
    planFacts: (path) => facts.get(path),
    inDocument: (path, wanted) => {
      const only = new Set(wanted);
      return (byPath.get(path) ?? []).filter((r) => only.has(r.item.id));
    },
    withId: (id) => ids.get(id) ?? [],
    withIds: (wanted) =>
      new Map(
        wanted.flatMap((id) => {
          const list = ids.get(id);
          return list ? [[id, list] as const] : [];
        }),
      ),
    withLongId: (bytes) =>
      all.filter((r) => Buffer.byteLength(r.item.id) > bytes),
    counts: (wanted) =>
      new Map(
        wanted.flatMap((id) => {
          const n = ids.get(id)?.length;
          return n ? [[id, n] as const] : [];
        }),
      ),
    withTitle: (title) => titles.get(title) ?? [],
    repeated: () =>
      [...ids].filter(([, list]) => list.length > 1).map(([id]) => id),
    owners: () => new Set(all.map((r) => r.item.owner)),
    count: () => all.length,
    kindsOf: (path) => {
      const kinds = new Map<string, number>();
      for (const r of byPath.get(path) ?? [])
        kinds.set(r.item.kind, (kinds.get(r.item.kind) ?? 0) + 1);
      return [...kinds].map(([kind, count]) => ({ kind, count }));
    },
    edgeCount: () => edgeCount,
    visits: () => visits,
    linkedTargets: (ids) => new Set(ids.filter((id) => into.has(id))),
    linksInto: (target) => into.get(target) ?? [],
    withTargetPrefix: (prefix) =>
      all.filter((r) =>
        planEdges(r.item, r.path, r.position).some((e) =>
          e.to.startsWith(prefix),
        ),
      ),
    linkingOutside: (path, known, conflicted) => {
      const resolves = new Set(known);
      const asked = new Set(conflicted);
      const outside = (to: string) =>
        !resolves.has(to) &&
        (!to.startsWith("plan:") || asked.has(to) || !ids.has(to.slice(5)));
      return (byPath.get(path) ?? []).filter((r) =>
        planEdges(r.item, r.path, r.position).some((e) => outside(e.to)),
      );
    },
    ids: () => ids.keys(),
  };
}

function readPage(document: ArchitectureDocument) {
  // The stored text is lazy. Read and verify it just once.
  const text = document.text;
  let read: ReturnType<typeof parseArchitectureJson>;
  try {
    read = parseArchitectureJson(text);
  } catch {
    return undefined;
  }
  const plan = planSchema.safeParse(read.value);
  return plan.success
    ? {
        items: plan.data.items,
        facts: { hash: hash(text), exactNumbers: read.exactNumbers },
      }
    : undefined;
}
