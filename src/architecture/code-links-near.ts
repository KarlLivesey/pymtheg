// SPDX-License-Identifier: MIT
/** Code near a record's planned structure, for ranking its link candidates.
 *
 * A record's parent, parts, siblings and planned connections may already be
 * linked to code. Their linked symbols point to where the record's own code
 * likely is, by generic graph links only:
 *  - a linked parent: its members (what it `contains`, and what the blocks
 *    that name it as `receiver` contain);
 *  - a planned `calls` from this record to a linked one: that symbol's
 *    callers; from a linked one to this record: its callees;
 *  - any other planned connection, either way: the linked symbol itself;
 *  - linked parts and siblings: the files their code is in.
 * Each place carries why it is near, e.g. "near R2's linked code (calls)". */
import type { DatabaseSync as Database } from "node:sqlite";
import type { ArchitectureEntity } from "./schema.js";
import type { StoredCodeLink } from "./code-links-types.js";
import { childRecords, connectionsInto, planRecord } from "./plan-rows.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";

/** Symbols and files near one record's planned structure, each with why. */
export interface NearCode {
  symbols: Map<string, string>;
  files: Map<string, string>;
}

const bare = (id: string) => id.replace(/^plan:/, "");
/** Pages of a record's children, read until there are none. */
function* children(db: Database, parent: string) {
  for (let offset = 0; ; offset += 200) {
    const page = childRecords(db, parent, offset, 200);
    yield* page.items;
    if (offset + page.items.length >= page.total || !page.items.length) return;
  }
}
function* incoming(db: Database, target: string) {
  for (let offset = 0; ; offset += 200) {
    const page = connectionsInto(db, target, offset, 200);
    yield* page.items;
    if (offset + page.items.length >= page.total || !page.items.length) return;
  }
}

/** The members of a symbol: what it contains, and what the blocks that
 * name it as their receiver contain (and those blocks). */
function members(graph: SqliteGraphStore, id: string): string[] {
  const found = new Set<string>();
  const contained = (holder: string) => {
    for (const link of graphStore.outgoing(graph, holder, "contains"))
      if (link.targetId) found.add(link.targetId);
  };
  contained(id);
  for (const link of graphStore.incoming(graph, id, "receiver"))
    if (link.sourceId) {
      found.add(link.sourceId);
      contained(link.sourceId);
    }
  found.delete(id);
  return [...found];
}

/** For each record, the code near its planned structure. Empty when the
 * plan rows are not current (a read-only open before any refresh). */
export function nearLinkedCode(
  db: Database | null,
  graph: SqliteGraphStore,
  records: readonly ArchitectureEntity[],
  links: readonly StoredCodeLink[],
): NearCode[] {
  const linkedTo = new Map<string, string[]>();
  for (const l of links)
    linkedTo.set(l.record, [...(linkedTo.get(l.record) ?? []), l.hint.graphId]);
  return records.map((record) => {
    const near: NearCode = { symbols: new Map(), files: new Map() };
    if (!db) return near;
    const item = planRecord(db, bare(record.id));
    if (!item) return near;
    const nearSymbols = (ids: Iterable<string>, why: string) => {
      for (const id of ids)
        if (!near.symbols.has(id)) near.symbols.set(id, why);
    };
    const nearFile = (symbol: string, why: string) => {
      const file = graphStore.getSymbol(graph, symbol)?.file;
      if (file && !near.files.has(file)) near.files.set(file, why);
    };
    const why = (other: string, relation: string) =>
      `near ${bare(other)}'s linked code (${relation})`;
    if (item.parent)
      for (const s of linkedTo.get(item.parent) ?? [])
        nearSymbols(members(graph, s), why(item.parent, "member"));
    for (const { kind, target } of item.links ?? [])
      for (const s of linkedTo.get(target) ?? [])
        nearSymbols(
          kind === "calls"
            ? graphStore
                .incoming(graph, s, "calls")
                .flatMap((l) => (l.sourceId ? [l.sourceId] : []))
            : [s],
          why(target, kind === "calls" ? "calls it" : kind),
        );
    for (const { source, kind } of incoming(db, record.id))
      for (const s of linkedTo.get(source) ?? [])
        nearSymbols(
          kind === "calls"
            ? graphStore
                .outgoing(graph, s, "calls")
                .flatMap((l) => (l.targetId ? [l.targetId] : []))
            : [s],
          why(source, kind === "calls" ? "called by it" : kind),
        );
    const family = [
      ...children(db, record.id),
      ...(item.parent ? children(db, item.parent) : []),
    ];
    for (const other of family) {
      const id = `plan:${String(other.id)}`;
      if (id === record.id) continue;
      for (const s of linkedTo.get(id) ?? [])
        nearFile(
          s,
          why(
            id,
            other.parent === record.id
              ? "same file as a part"
              : "same file as a sibling",
          ),
        );
    }
    return near;
  });
}
