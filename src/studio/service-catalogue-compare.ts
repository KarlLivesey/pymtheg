// SPDX-License-Identifier: MIT
/** Two revisions of one catalogue compared by stable ID.
 *
 * Revisions of a catalogue keep their stable IDs; the index gives each
 * revision's definition its own ID and the shared one as `conflictOf`
 * (model-build.ts). Matching the functions and types of two documents by
 * that stable ID says what one revision added, removed and changed. A
 * change is a different content hash or a different set of resolved
 * relationships (a callee the other revision removed, say); for the rows on
 * the page it is spelled out from the index and the record data at each entity's pointer
 * (the same reading `architectureRecord` does): the name, the status, the
 * record's changed fields and its added and removed relationships (a
 * target by its stable ID, or by name and "(unresolved)"). */
import { fieldChanges, type FieldChange } from "../architecture/diff.js";
import { architectureDetail } from "../architecture/model.js";
import { edgeTargetKind, joinsRevisions } from "../architecture/model-build.js";
import { orderedFunctionFields } from "../architecture/model-catalogue.js";
import type {
  ArchitectureDocument,
  ArchitectureEntity,
} from "../architecture/schema.js";
import {
  readStoreDocument,
  readStoreViewAsync,
} from "../architecture/store.js";
import type { ArchitectureView } from "../architecture/view.js";
import { StudioError } from "./errors.js";
import * as architectureAccess from "./service-architecture-access.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";

/** Kinds a catalogue revision defines and a comparison reports. */
const compared = new Set(["function", "type"]);
/** Bounds on one row's detail. */
const shownFields = 50;
const shownEdges = 20;

export interface CatalogueChange {
  /** The ID the revisions share (`function:F1`). */
  stableId: string;
  kind: string;
  change: "added" | "removed" | "changed";
  from: { id: string; name: string; status: string } | null;
  to: { id: string; name: string; status: string } | null;
  /** Changed rows only. What changed: the record's own content, what its
   * relationships resolve to, or both. */
  changedIn?: "content" | "relationships" | "both";
  renamed?: boolean;
  statusChanged?: boolean;
  fields?: FieldChange[];
  fieldsTruncated?: boolean;
  edgesAdded?: string[];
  edgesRemoved?: string[];
  edgesTruncated?: boolean;
}

const stable = (e: ArchitectureEntity) => e.conflictOf ?? e.id;

/** The documents each catalogue shares a declared stable ID with,
 * transitively: the index's revision-family rule (`joinsRevisions`). */
function revisionFamily(index: ArchitectureView, document: string) {
  const byId = new Map<string, Set<string>>();
  for (const e of index.entities())
    if (e.conflictOf && joinsRevisions(e))
      byId.set(
        e.conflictOf,
        (byId.get(e.conflictOf) ?? new Set()).add(e.document),
      );
  const family = new Set([document]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const documents of byId.values())
      if ([...documents].some((d) => family.has(d)))
        for (const d of documents)
          if (!family.has(d)) {
            family.add(d);
            grew = true;
          }
  }
  return family;
}

/** The other revisions of `document`'s catalogue, in path order. */
export async function catalogueRevisions(
  architecture: ArchitectureAccess,
  revision: string,
  document: string,
): Promise<string[]> {
  const store = await architectureAccess.open(architecture),
    index = store ? await readStoreViewAsync(store, revision) : undefined;
  if (!index) throw new StudioError(404, "Architecture revision not found");
  return [...revisionFamily(index, document)]
    .filter((d) => d !== document)
    .sort();
}

/** What `to` adds, removes and changes against `from`, one page of rows
 * ordered by kind and stable ID, with totals per change. */
export async function compareCatalogues(
  architecture: ArchitectureAccess,
  revision: string,
  from: string,
  to: string,
  offset: number,
  limit: number,
) {
  const store = await architectureAccess.open(architecture),
    index = store ? await readStoreViewAsync(store, revision) : undefined;
  if (!store || !index)
    throw new StudioError(404, "Architecture revision not found");
  for (const path of [from, to])
    if (!index.documents.some((d) => d.path === path))
      throw new StudioError(404, `No document ${path} in this revision`);
  if (from === to || !revisionFamily(index, from).has(to))
    throw new StudioError(
      400,
      `${from} and ${to} are not two revisions of one catalogue: they share no stable function or type ID.`,
    );
  const definitions = (path: string) => {
    const found = new Map<string, ArchitectureEntity>();
    for (const e of index.entities())
      if (e.document === path && compared.has(e.kind)) found.set(stable(e), e);
    return found;
  };
  const before = definitions(from),
    after = definitions(to);
  // Relationships by kind and target, the target by its stable ID (or by
  // name, unresolved): a record whose own text is unchanged still changes
  // when what it calls resolves differently (a callee removed, say).
  // The last of an ID listed more than once, as a map of the index keeps.
  const entities = { get: (id: string) => index.withId(id).at(-1) };
  // An unresolved target defined only in another revision says so, as the
  // index's warning does: only a definition of the kind the edge resolves
  // to counts (a call's function, a type reference's type).
  const definedIn = new Map<string, Set<string>>();
  const named = (kind: string, key: string) => JSON.stringify([kind, key]);
  for (const e of index.entities())
    if (compared.has(e.kind))
      definedIn.set(
        named(e.kind, e.key),
        (definedIn.get(named(e.kind, e.key)) ?? new Set()).add(e.document),
      );
  const outgoing = new Map<string, string[]>();
  for (const edge of index.edges()) {
    const target = entities.get(edge.to);
    const candidates = definedIn.get(
      named(edgeTargetKind(edge.kind), edge.targetName),
    );
    const elsewhere = [...(candidates ?? [])]
      .filter((d) => d !== edge.document)
      .sort();
    const shown = target
      ? `${edge.kind} ${stable(target)}`
      : elsewhere.length
        ? `${edge.kind} ${edge.targetName} (unresolved: only in ${elsewhere.join(", ")})`
        : `${edge.kind} ${edge.targetName} (unresolved)`;
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), shown]);
  }
  const edgesOf = (e: ArchitectureEntity) => new Set(outgoing.get(e.id) ?? []);
  const sameEdges = (a: ArchitectureEntity, b: ArchitectureEntity) => {
    const [was, now] = [edgesOf(a), edgesOf(b)];
    return was.size === now.size && [...was].every((x) => now.has(x));
  };
  const rows: {
    stableId: string;
    kind: string;
    change: CatalogueChange["change"];
    a?: ArchitectureEntity;
    b?: ArchitectureEntity;
  }[] = [];
  for (const [id, a] of before) {
    const b = after.get(id);
    if (!b) rows.push({ stableId: id, kind: a.kind, change: "removed", a });
    else if (a.contentHash !== b.contentHash || !sameEdges(a, b))
      rows.push({ stableId: id, kind: a.kind, change: "changed", a, b });
  }
  for (const [id, b] of after)
    if (!before.has(id))
      rows.push({ stableId: id, kind: b.kind, change: "added", b });
  rows.sort(
    (x, y) =>
      (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0) ||
      (x.stableId < y.stableId ? -1 : x.stableId > y.stableId ? 1 : 0),
  );
  const documents = new Map<string, ArchitectureDocument>();
  const data = (e: ArchitectureEntity) => {
    let document = documents.get(e.document);
    if (!document) {
      document = readStoreDocument(store, revision, e.document);
      documents.set(e.document, document);
    }
    return architectureDetail(document, e.pointer);
  };
  const side = (e: ArchitectureEntity | undefined) =>
    e ? { id: e.id, name: e.key, status: e.status } : null;
  const items: CatalogueChange[] = rows
    .slice(offset, offset + limit)
    .map((row) => {
      const item: CatalogueChange = {
        stableId: row.stableId,
        kind: row.kind,
        change: row.change,
        from: side(row.a),
        to: side(row.b),
      };
      if (row.change !== "changed") return item;
      const [a, b] = [row.a!, row.b!];
      const fields = fieldChanges(
        data(a),
        data(b),
        shownFields,
        a.kind === "function" ? orderedFunctionFields : [],
      );
      const [was, now] = [edgesOf(a), edgesOf(b)];
      const added = [...now].filter((x) => !was.has(x)).sort();
      const removed = [...was].filter((x) => !now.has(x)).sort();
      const content = a.contentHash !== b.contentHash;
      const relationships = added.length > 0 || removed.length > 0;
      return {
        ...item,
        changedIn:
          content && relationships
            ? "both"
            : content
              ? "content"
              : "relationships",
        renamed: a.key !== b.key,
        statusChanged: a.status !== b.status,
        fields: fields.changes,
        fieldsTruncated: fields.truncated,
        edgesAdded: added.slice(0, shownEdges),
        edgesRemoved: removed.slice(0, shownEdges),
        edgesTruncated:
          added.length > shownEdges || removed.length > shownEdges,
      };
    });
  const count = (change: CatalogueChange["change"]) =>
    rows.filter((r) => r.change === change).length;
  return {
    revision: index.id,
    from,
    to,
    totals: {
      added: count("added"),
      removed: count("removed"),
      changed: count("changed"),
      unchanged: before.size - count("removed") - count("changed"),
    },
    total: rows.length,
    offset,
    items,
    nextOffset: offset + limit < rows.length ? offset + limit : null,
  };
}
