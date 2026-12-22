// SPDX-License-Identifier: MIT
// What a file's links point to: a decision sets a link's target and class,
// and writes a row for each further target and each library target.
import type { GraphLibrary, GraphLink, Json } from "../types.js";
import { addedLinkKey, firstKey, idBytes, parsedLinkKey } from "./keys.js";
import { jsonColumn, linkRow } from "./rows.js";
import { linkStates } from "./schema.js";
import {
  fileNumber,
  numberOf,
  statement,
  symbolNumber,
  write,
  type NumberedStore,
} from "./store.js";
import { textColumn } from "./text.js";

type Targets = Pick<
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

/**
 * Writes the decisions for one file's parsed links and the links its analysis
 * added, in place of those written before. A link without a decision is open, with its
 * data as analysed.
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
    clearDecisions(store, file);
    const update = statement(
      store,
      "UPDATE link SET target=?,state=? WHERE id=?",
    );
    for (const link of decided) {
      const key = parsedLinkKey(file, link.position);
      if (Object.hasOwn(link, "data"))
        statement(store, "INSERT INTO link_data VALUES (?,?)").run(
          key,
          jsonColumn(link.data),
        );
      if (link.resolution === "unresolved") continue;
      update.run(target(store, link), state(link), key);
      insertTargets(store, key, link);
    }
    for (const [position, link] of added.entries()) {
      const key = addedLinkKey(file, position);
      const source =
        link.sourceId === null ? null : symbolNumber(store, link.sourceId);
      statement(store, "INSERT INTO link VALUES (?,?,?,?,?,?,?,?,?,?)").run(
        ...linkRow(
          store,
          key,
          link,
          { source, target: target(store, link), state: state(link) },
          idBytes(link.id),
        ),
      );
      insertTargets(store, key, link);
    }
    return decided.length + added.length;
  });
}
const state = (link: Targets) => linkStates.indexOf(link.resolution);
const target = (store: NumberedStore, link: Targets) =>
  link.targetId === null ? null : symbolNumber(store, link.targetId);

function clearDecisions(store: NumberedStore, file: number): void {
  const rows = [firstKey(file), firstKey(file + 1)];
  for (const table of ["link_data", "candidate", "library_use"])
    statement(store, `DELETE FROM ${table} WHERE link>=? AND link<?`).run(
      ...rows,
    );
  statement(store, "DELETE FROM link WHERE id>=? AND id<?").run(
    addedLinkKey(file, 0),
    rows[1]!,
  );
  statement(
    store,
    "UPDATE link SET target=NULL,state=0 WHERE id>=? AND id<? AND state<>0",
  ).run(...rows);
}

/** The members of a set of several targets, and the library targets. */
function insertTargets(store: NumberedStore, key: number, link: Targets): void {
  for (const { id } of link.candidates)
    statement(store, "INSERT INTO candidate VALUES (?,?)").run(
      key,
      symbolNumber(store, id),
    );
  for (const library of link.libraries ?? [])
    statement(store, "INSERT INTO library_use VALUES (?,?)").run(
      key,
      libraryNumber(store, library),
    );
}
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
