// SPDX-License-Identifier: MIT
// What a file's links point to: a decision sets a link's target and class,
// and writes a row for each further target and each library target.
import type { SQLInputValue } from "node:sqlite";
import type { GraphLibrary, GraphLink, Json, LinkDraft } from "../types.js";
import { count } from "../work.js";
import { heldLinksOf } from "./held-links.js";
import { addedLinkKey, firstKey, idBytes, parsedLinkKey } from "./keys.js";
import {
  freeKeys,
  insertRows,
  jsonColumn,
  linkRow,
  updateRow,
} from "./rows.js";
import { linkStates } from "./schema.js";
import {
  fileNumber,
  numberOf,
  statement,
  symbolNumber,
  write,
  type NumberedStore,
} from "./store.js";
import { textColumn, textOf } from "./text.js";

export type Targets = Pick<
  GraphLink,
  "targetId" | "candidates" | "libraries" | "resolution"
>;
/**
 * The decision for a parsed link, by its place in its file's parse result.
 * `data` is given only where the decided link's data differs from the
 * analysed one's (a toolchain record taken or withdrawn, a reason for an open
 * link given or cleared): both are kept. Nothing else of a link has two
 * versions: its kind, name, range and source are the analysis's, and its
 * targets and class only a decision's.
 */
export interface DecidedLink extends Targets {
  position: number;
  data?: Json | undefined;
}

/** A link that an analysis adds, with its own id. */
export type AddedRow = Targets &
  Pick<GraphLink, "id" | "sourceId" | "kind" | "targetName" | "range" | "data">;

/** What a link's rows hold of its decision. */
export interface Decision {
  target: number | null;
  state: number;
  /** The set members and library targets, by number, in order. */
  members: string;
  libraries: string;
  /** The decided data, where it is not the analysed; null for none. */
  data?: string | null;
}
const OPEN: Decision = { target: null, state: 0, members: "", libraries: "" };

/**
 * Makes one file's links what was decided for it: `decided` for its parsed
 * links and `added` for those its analysis added. A parsed link without a
 * decision is open, with its data as analysed. Only what differs from the
 * decisions stored is written.
 */
export function writeDecisions(
  store: NumberedStore,
  path: string,
  decided: readonly DecidedLink[],
  added: readonly GraphLink[],
): void {
  write(store, () => {
    const file = fileNumber(store, path);
    if (file === undefined)
      throw Error("Decisions for a file not in the graph");
    const held = heldLinksOf(store, file);
    if (held) return insertDecided(store, file, held, decided, added);
    const stored = storedDecisions(store, file);
    let written = 0;
    const decide = (key: number, wanted: Decision) => {
      written += Number(
        writeDecision(store, key, stored.get(key) ?? OPEN, wanted),
      );
      stored.delete(key);
    };
    for (const link of decided) {
      const wanted = decisionOf(store, link);
      if (Object.hasOwn(link, "data")) wanted.data = jsonColumn(link.data);
      decide(parsedLinkKey(file, link.position), wanted);
    }
    written += writeAdded(store, file, added, stored);
    for (const key of [...stored.keys()]) decide(key, OPEN);
    if (written) store.changedFiles?.add(file);
    return written;
  });
}

/** Writes the links that a first index holds still: nothing was decided for
 * their files. */
export function linkRemaining(store: NumberedStore): void {
  for (const file of store.heldLinks?.files() ?? []) {
    const held = heldLinksOf(store, file);
    if (held) write(store, () => insertDecided(store, file, held, [], []));
  }
}

/** Writes the links a first index held for a file, each row once: with what
 * it points to, and its data as analysed. */
function insertDecided(
  store: NumberedStore,
  file: number,
  held: readonly LinkDraft[],
  decided: readonly DecidedLink[],
  added: readonly AddedRow[],
): number {
  const sources = new Map(
    statement(store, "SELECT id,key FROM symbol WHERE id>=? AND id<?")
      .all(firstKey(file), firstKey(file + 1))
      .map((row) => [textOf(row.key), Number(row.id)]),
  );
  const decisions: DecidedLink[] = [];
  for (const link of decided) decisions[link.position] = link;
  return insertLinks(store, file, held, sources, decisions, added);
}
/** Writes a file's links, each row once: `decisions` are in their order,
 * with none for an open link, and `sources` the rows of its symbols. */
export function insertLinks(
  store: NumberedStore,
  file: number,
  links: readonly LinkDraft[],
  sources: ReadonlyMap<string, number>,
  decisions: readonly (Targets | DecidedLink | undefined)[],
  added: readonly AddedRow[],
): number {
  const beside: Record<"candidate" | "library_use" | "link_data", Row[]> = {
    candidate: [],
    library_use: [],
    link_data: [],
  };
  const rows = links.map((link, position): Row => {
    const key = parsedLinkKey(file, position);
    const source =
      link.sourceKey === null ? null : sources.get(link.sourceKey)!;
    const decision = decisions[position];
    if (!decision) return linkRow(store, key, link, { ...OPEN, source }, null);
    const { target, state, members, libraries } = decisionOf(store, decision);
    for (const symbol of numbersIn(members))
      beside.candidate.push([key, symbol]);
    for (const library of numbersIn(libraries))
      beside.library_use.push([key, library]);
    if ("data" in decision)
      beside.link_data.push([key, jsonColumn(decision.data)]);
    return linkRow(store, key, link, { source, target, state }, null);
  });
  insertRows(store, "link", 10, rows);
  for (const [table, added] of Object.entries(beside))
    insertRows(store, table, 2, added);
  count("store.linkRowsInserted", rows.length);
  store.filesLinked.add(file);
  return rows.length + writeAdded(store, file, added, new Map());
}
type Row = SQLInputValue[];
const numbersIn = (list: string): number[] =>
  list ? list.split(",").map(Number) : [];

/** Most links have neither members nor libraries, or one library. */
const list = <T>(items: readonly T[], numberOf: (item: T) => number) =>
  items.length < 2
    ? items.map(numberOf).join()
    : [...new Set(items.map(numberOf))].sort((a, b) => a - b).join();
function decisionOf(store: NumberedStore, link: Targets): Decision {
  const known = store.decided?.known.get(link);
  if (known) return known;
  const decision = {
    target: link.targetId === null ? null : symbolNumber(store, link.targetId),
    state: linkStates.indexOf(link.resolution),
    members: list(link.candidates, ({ id }) => symbolNumber(store, id)),
    libraries: list(link.libraries ?? [], (library) =>
      libraryNumber(store, library),
    ),
  };
  store.decided?.known.set(link, decision);
  return decision;
}
/** The decisions a file's links hold, but for the open ones. */
function storedDecisions(
  store: NumberedStore,
  file: number,
): Map<number, Decision> {
  const among = (column: string, table: string) =>
    `(SELECT group_concat(${column},',' ORDER BY ${column}) FROM ${table} WHERE link=l.id)`;
  return new Map(
    statement(
      store,
      `SELECT l.id,l.target,l.state,${among("symbol", "candidate")} AS members,${among("library", "library_use")} AS libraries,
         d.link IS NOT NULL AS own,d.data
       FROM link l LEFT JOIN link_data d ON d.link=l.id WHERE l.id>=? AND l.id<? AND (l.state<>0 OR d.link IS NOT NULL)`,
    )
      .all(firstKey(file), firstKey(file + 1))
      .map((row) => [
        Number(row.id),
        {
          target: row.target as number | null,
          state: Number(row.state),
          members: (row.members ?? "") as string,
          libraries: (row.libraries ?? "") as string,
          ...(row.own ? { data: row.data as string | null } : {}),
        },
      ]),
  );
}
/** Writes what differs between two decisions of a link. */
function writeDecision(
  store: NumberedStore,
  key: number,
  stored: Decision,
  wanted: Decision,
): boolean {
  let changed =
    stored.target !== wanted.target || stored.state !== wanted.state;
  if (changed) {
    count("store.linkRowsUpdated");
    statement(store, "UPDATE link SET target=?,state=? WHERE id=?").run(
      wanted.target,
      wanted.state,
      key,
    );
  }
  const replace = (table: string, before: string, after: string) => {
    if (before === after) return;
    changed = true;
    if (before) statement(store, `DELETE FROM ${table} WHERE link=?`).run(key);
    for (const number of numbersIn(after))
      statement(store, `INSERT INTO ${table} VALUES (?,?)`).run(key, number);
  };
  replace("candidate", stored.members, wanted.members);
  replace("library_use", stored.libraries, wanted.libraries);
  store.librariesFreed ||=
    !!stored.libraries && stored.libraries !== wanted.libraries;
  if (stored.data !== wanted.data) {
    changed = true;
    if (wanted.data === undefined)
      statement(store, "DELETE FROM link_data WHERE link=?").run(key);
    else
      statement(store, "INSERT OR REPLACE INTO link_data VALUES (?,?)").run(
        key,
        wanted.data,
      );
  }
  return changed;
}
/** Removes links with what was decided for them. */
export function removeLinks(
  store: NumberedStore,
  keys: Iterable<number>,
): void {
  for (const key of keys) {
    openLink(store, key);
    statement(store, "DELETE FROM link WHERE id=?").run(key);
  }
}
/** Removes what was decided for a link but its target and class. */
export function openLink(store: NumberedStore, key: number): void {
  for (const table of ["candidate", "link_data", "library_use"]) {
    const { changes } = statement(
      store,
      `DELETE FROM ${table} WHERE link=?`,
    ).run(key);
    store.librariesFreed ||= table === "library_use" && !!changes;
  }
}

/** Makes a file's added links these. One already stored keeps its number. */
function writeAdded(
  store: NumberedStore,
  file: number,
  added: readonly AddedRow[],
  decisions: Map<number, Decision>,
): number {
  const stored = new Map(
    statement(store, "SELECT * FROM link WHERE id>=? AND id<?")
      .all(addedLinkKey(file, 0), firstKey(file + 1))
      .map((row) => [hexOf(row.public), row]),
  );
  const wanted = new Set(added.map((link) => hexOf(idBytes(link.id))));
  const removed = [...stored].filter(([id]) => !wanted.has(id));
  for (const [id, row] of removed) {
    decisions.delete(Number(row.id));
    removeLinks(store, [Number(row.id)]);
    stored.delete(id);
  }
  const free = freeKeys(
    addedLinkKey(file, 0),
    Array.from(stored.values(), (row) => Number(row.id)),
  );
  let written = removed.length;
  for (const link of added) {
    const id = idBytes(link.id);
    const row = stored.get(hexOf(id));
    const key = row ? Number(row.id) : free();
    const decision = decisionOf(store, link);
    const source =
      link.sourceId === null ? null : symbolNumber(store, link.sourceId);
    if (!row) {
      addedLinkKey(file, key - addedLinkKey(file, 0));
      const { target, state } = decision;
      insertRows(store, "link", 10, [
        linkRow(store, key, link, { source, target, state }, id),
      ]);
      count("store.linkRowsInserted");
      writeDecision(
        store,
        key,
        { ...decision, members: "", libraries: "" },
        decision,
      );
      written++;
      continue;
    }
    const values = linkRow(store, key, link, { ...OPEN, source }, id);
    const columns = ["source", "kind", "start", "stop", "name", "data"];
    const moved = updateRow(
      store,
      "link",
      columns,
      row,
      [1, 3, 5, 6, 7, 8].map((at) => values[at]!),
    );
    const before = decisions.get(key) ?? OPEN;
    decisions.delete(key);
    if (writeDecision(store, key, before, decision) || moved) written++;
  }
  return written;
}
const hexOf = (bytes: unknown) =>
  Buffer.from(bytes as Uint8Array).toString("hex");

/** A library target's row. Its id leaves out what proves it and what states
 * its version, so targets that differ in those have rows of their own. */
function libraryNumber(store: NumberedStore, library: GraphLibrary): number {
  const { id, ecosystem, unit, symbol, version, versionSource, evidence } =
    library;
  const optional = (value: string | undefined) =>
    value === undefined ? null : textColumn(value);
  const source = optional(versionSource);
  const known = JSON.stringify([id, evidence, versionSource]);
  return numberOf(store.numbers.library, known, () =>
    Number(
      statement(
        store,
        "SELECT id FROM library WHERE public=? AND evidence=? AND version_source IS ?",
      ).get(idBytes(id), evidence, source)?.id ??
        statement(
          store,
          "INSERT INTO library(public,ecosystem,unit,symbol,version,version_source,evidence) VALUES (?,?,?,?,?,?,?)",
        ).run(
          idBytes(id),
          ecosystem,
          textColumn(unit),
          optional(symbol),
          optional(version),
          source,
          evidence,
        ).lastInsertRowid,
    ),
  );
}
