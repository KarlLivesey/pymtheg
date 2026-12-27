// SPDX-License-Identifier: MIT
// What a file uses and is used by, by name: its links to and from other files
// with the declaration at each end, and those that lead nowhere known. Counts
// are of the links as decided; until a first index finishes there are none.
import { STRUCTURE } from "../store-rollup.js";
import type { LinkClass } from "../store-view.js";
import { fileOfKey, firstKey } from "./keys.js";
import { read, symbolId } from "./read.js";
import { fileNumber, statement, type NumberedStore } from "./store.js";
import { textOf } from "./text.js";

export type TieDirection = "in" | "out";

/** Another file, with how many links there are between the two. */
export interface TiedFile {
  path: string;
  links: number;
}
/** A declaration of another file and one of this file that links join. */
export interface NamedTie {
  file: string;
  /** Null for a file's own code outside any declaration. */
  other: string | null;
  name: string;
  identity: string;
  symbolKind: string;
  own: string | null;
  kind: string;
  /** A link that has several targets for certain has one of these for each. */
  class: Extract<LinkClass, "resolved" | "all-of">;
  links: number;
}
export interface OpenLink {
  source: string | null;
  name: string;
  kind: string;
  start: number;
  /** Why it is open, as its language's analysis recorded it. */
  reason: string | null;
}

const counted = `l.kind IS NOT (SELECT id FROM word WHERE text='${STRUCTURE}')`;
const within = (key: string) => `${key}>=:first AND ${key}<:end`;
/** The symbol that stands for a file itself: its links are the file's own. */
const standsForFile = (s: string) =>
  `(${s}.key IN ('file','module') AND ${s}.kind IN (SELECT id FROM word WHERE text IN ('file','module')))`;

/** The links between a file and others: `other` and `own` are the keys of the
 * two ends, null where the end is no declaration, and `file` is the other
 * file's number. */
const between = {
  out: `SELECT ${fileOfKey("l.target")} AS file,l.target AS other,l.source AS own,l.kind,'resolved' AS class
      FROM link l WHERE ${within("l.id")} AND l.target IS NOT NULL AND NOT (${within("l.target")}) AND ${counted}
    UNION ALL SELECT ${fileOfKey("c.symbol")},c.symbol,l.source,l.kind,'all-of'
      FROM link l CROSS JOIN candidate c ON c.link=l.id
      WHERE ${within("l.id")} AND l.target IS NULL AND NOT (${within("c.symbol")}) AND ${counted}`,
  in: `SELECT ${fileOfKey("l.id")} AS file,l.source AS other,l.target AS own,l.kind,'resolved' AS class
      FROM link l WHERE ${within("l.target")} AND NOT (${within("l.id")}) AND ${counted}
    UNION ALL SELECT ${fileOfKey("l.id")},l.source,c.symbol,l.kind,'all-of'
      FROM candidate c CROSS JOIN link l ON l.id=c.link
      WHERE ${within("c.symbol")} AND NOT (${within("l.id")}) AND ${counted}`,
};

const bounds = (store: NumberedStore, path: string) => {
  const file = fileNumber(store, path) ?? -1;
  return { first: firstKey(file), end: firstKey(file + 1) };
};

/** Every file with a link from (`in`) or to (`out`) this one, most first. */
export const tiedFiles = (
  store: NumberedStore,
  path: string,
  direction: TieDirection,
): TiedFile[] =>
  read(store, (rows) =>
    rows.analysed
      ? statement(
          store,
          `SELECT f.path,g.links FROM (SELECT file,count(*) AS links FROM (${between[direction]}) GROUP BY file) g
           JOIN file f ON f.id=g.file ORDER BY g.links DESC,f.path`,
        )
          .all(bounds(store, path))
          .map((row) => ({ path: textOf(row.path), links: Number(row.links) }))
      : [],
  );

/** The ties with the files named, by the declarations at both ends. */
export const namedTies = (
  store: NumberedStore,
  path: string,
  direction: TieDirection,
  files: readonly string[],
): NamedTie[] =>
  read(store, (rows) => {
    if (!rows.analysed || !files.length) return [];
    const numbers = files.flatMap((file) => fileNumber(store, file) ?? []);
    return statement(
      store,
      `SELECT f.path,${symbolId("s")} AS other,s.name,s.identity,sk.text AS symbolKind,
         ${symbolId("o")} AS own,k.text AS kind,g.class,g.links
       FROM (SELECT file,other,own,kind,class,count(*) AS links FROM (${between[direction]})
             WHERE file IN (SELECT value FROM json_each(:files)) GROUP BY 1,2,3,4,5) g
       CROSS JOIN file f ON f.id=g.file CROSS JOIN word k ON k.id=g.kind
       LEFT JOIN symbol s ON s.id=g.other AND NOT ${standsForFile("s")}
       LEFT JOIN word sk ON sk.id=s.kind
       LEFT JOIN symbol o ON o.id=g.own AND NOT ${standsForFile("o")}
       ORDER BY f.path,s.id,o.id,k.text,g.class`,
    )
      .all({ ...bounds(store, path), files: JSON.stringify(numbers) })
      .map((row): NamedTie => {
        const name = row.other === null ? "" : textOf(row.name);
        return {
          file: textOf(row.path),
          other: row.other as string | null,
          name,
          identity: row.identity === null ? name : textOf(row.identity),
          symbolKind: row.other === null ? "" : textOf(row.symbolKind),
          own: row.own as string | null,
          kind: textOf(row.kind),
          class: row.class as NamedTie["class"],
          links: Number(row.links),
        };
      });
  });

/** A file's links that reach no declaration of the project: how many of each
 * kind, and the first `limit` of those not known, calls before the rest. */
export const linksOutOfSight = (
  store: NumberedStore,
  path: string,
  limit: number,
): {
  counts: { kind: string; class: "unresolved" | "library"; links: number }[];
  open: OpenLink[];
} =>
  read(store, (rows) => {
    if (!rows.analysed) return { counts: [], open: [] };
    const range = bounds(store, path);
    return {
      counts: statement(
        store,
        `SELECT k.text AS kind,CASE l.state WHEN 0 THEN 'unresolved' ELSE 'library' END AS class,count(*) AS links
         FROM link l CROSS JOIN word k ON k.id=l.kind
         WHERE ${within("l.id")} AND ${counted} AND l.target IS NULL
           AND (l.state<2 OR NOT EXISTS (SELECT 1 FROM candidate WHERE link=l.id))
         GROUP BY 1,2 ORDER BY 1,2`,
      )
        .all(range)
        .map((row) => ({
          kind: textOf(row.kind),
          class: row.class as "unresolved" | "library",
          links: Number(row.links),
        })),
      open: statement(
        store,
        `SELECT ${symbolId("s")} AS source,g.name,g.kind,g.start,
           coalesce(json_extract(g.data,'$.reason'),json_extract(g.data,'$.open.reason'),json_extract(g.data,'$.uncertainty')) AS reason
         FROM (SELECT l.id,l.source,l.name,k.text AS kind,l.start,l.data FROM decided_link l CROSS JOIN word k ON k.id=l.kind
               WHERE ${within("l.id")} AND l.state=0 AND ${counted}
               ORDER BY k.text<>'calls',l.start,l.id LIMIT :limit) g
         LEFT JOIN symbol s ON s.id=g.source AND NOT ${standsForFile("s")}
         ORDER BY g.kind<>'calls',g.start,g.id`,
      )
        .all({ ...range, limit })
        .map((row) => ({
          source: row.source as string | null,
          name: textOf(row.name),
          kind: textOf(row.kind),
          start: Number(row.start),
          reason: typeof row.reason === "string" ? row.reason : null,
        })),
    };
  });
