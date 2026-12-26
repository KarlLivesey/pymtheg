// SPDX-License-Identifier: MIT
import { STRUCTURE } from "../store-rollup.js";
import { fileOf, read, symbolAt, symbolId, wordAt } from "./read.js";
import { statement, type NumberedStore } from "./store.js";
import { textOf } from "./text.js";

/** Where a declaration is used (`in`) or uses others (`out`), structure
 * aside: one row for each link and each of its ends, by file and place. No
 * link's data is read, so many thousands cost little. */
export interface LinkSite {
  /** The other end: null for a file's own code outside any declaration. */
  other: string | null;
  name: string;
  identity: string;
  symbolKind: string;
  /** The other end's file, and the one the link is written in. */
  file: string;
  at: string;
  kind: string;
  /** What names it: `store.open`, `read`. */
  start: number;
  stop: number;
}
const counted = `l.kind IS NOT (SELECT id FROM word WHERE text='${STRUCTURE}')`;
const membersOf = "link l CROSS JOIN candidate c ON c.link=l.id";
const sites = {
  in: `SELECT l.source AS other,l.id,l.kind,l.start,l.stop FROM link l WHERE l.target=:id AND ${counted}
    UNION ALL SELECT l.source,l.id,l.kind,l.start,l.stop FROM candidate c CROSS JOIN link l ON l.id=c.link
    WHERE c.symbol=:id AND ${counted}`,
  out: `SELECT l.target AS other,l.id,l.kind,l.start,l.stop FROM link l WHERE l.source=:id AND l.target IS NOT NULL AND ${counted}
    UNION ALL SELECT c.symbol,l.id,l.kind,l.start,l.stop FROM ${membersOf} WHERE l.source=:id AND ${counted}`,
};
export const linkSites = (
  store: NumberedStore,
  id: string,
  direction: "out" | "in",
): LinkSite[] =>
  read(store, (rows) => {
    const key = symbolAt(store, rows, id);
    if (!rows.analysed || key === undefined) return [];
    const pathAt = (key: number) => fileOf(store, rows, key).path;
    return statement(
      store,
      `SELECT ${symbolId("s")} AS other,s.id AS place,s.name,s.identity,s.kind AS symbolKind,g.id AS link,g.kind,g.start,g.stop
       FROM (${sites[direction]}) g LEFT JOIN symbol s ON s.id=g.other ORDER BY g.id`,
    )
      .all({ id: key })
      .map((row) => {
        const at = pathAt(Number(row.link));
        const name = row.other === null ? "" : textOf(row.name);
        return {
          other: row.other as string | null,
          name,
          identity: row.identity === null ? name : textOf(row.identity),
          symbolKind: row.other === null ? "" : wordAt(store, row.symbolKind),
          file: row.other === null ? at : pathAt(Number(row.place)),
          at,
          kind: wordAt(store, row.kind),
          start: Number(row.start),
          stop: Number(row.stop),
        };
      });
  });
