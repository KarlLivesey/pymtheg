// SPDX-License-Identifier: MIT
// What a file uses and is used by, by name: its links to and from other files
// with the declaration at each end, and those that lead nowhere known. Counts
// are of the links as decided; until a first index finishes there are none.
import type { LinkClass } from "../store-view.js";
import { isTestPath } from "../test-paths.js";
import { fileOfKey } from "./keys.js";
import {
  bounds,
  counted,
  membersOf,
  standsForFile,
  within,
} from "./link-sql.js";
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

/** The links between a file and others: `other` and `own` are the keys of the
 * two ends, null where the end is no declaration, and `file` is the other
 * file's number. */
export const linksBetween = {
  out: `SELECT ${fileOfKey("l.target")} AS file,l.target AS other,l.source AS own,l.kind,'resolved' AS class
      FROM link l WHERE ${within("l.id")} AND l.target IS NOT NULL AND NOT (${within("l.target")}) AND ${counted}
    UNION ALL SELECT ${fileOfKey("c.symbol")},c.symbol,l.source,l.kind,'all-of'
      FROM ${membersOf}
      WHERE ${within("l.id")} AND l.target IS NULL AND NOT (${within("c.symbol")}) AND ${counted}`,
  in: `SELECT ${fileOfKey("l.id")} AS file,l.source AS other,l.target AS own,l.kind,'resolved' AS class
      FROM link l WHERE ${within("l.target")} AND NOT (${within("l.id")}) AND ${counted}
    UNION ALL SELECT ${fileOfKey("l.id")},l.source,c.symbol,l.kind,'all-of'
      FROM candidate c CROSS JOIN link l ON l.id=c.link
      WHERE ${within("c.symbol")} AND NOT (${within("l.id")}) AND ${counted}`,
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
          `SELECT f.path,g.links FROM (SELECT file,count(*) AS links FROM (${linksBetween[direction]}) GROUP BY file) g
           JOIN file f ON f.id=g.file ORDER BY g.links DESC,f.path`,
        )
          .all(bounds(store, path))
          .map((row) => ({ path: textOf(row.path), links: Number(row.links) }))
      : [],
  );

/** Who uses a declaration of a file. */
export interface UsersOfName {
  /** The file outside that uses it most, tests aside, of `files`. */
  first: string | null;
  files: number;
  tests: number;
  /** Something else in its own file does. */
  isHere: boolean;
}
/** Who uses each declaration of a file, for all of them in one pass: of one
 * at a time its files are counted, however many there are. That a file only
 * imports it is no use of it. */
export const usersOfNames = (
  store: NumberedStore,
  path: string,
): Map<string, UsersOfName> =>
  read(store, (rows) => {
    const found = new Map<string, UsersOfName>();
    if (!rows.analysed) return found;
    const of = (id: string) => {
      let users = found.get(id);
      if (!users)
        found.set(
          id,
          (users = { first: null, files: 0, tests: 0, isHere: false }),
        );
      return users;
    };
    const range = bounds(store, path);
    for (const row of statement(
      store,
      `SELECT ${symbolId("s")} AS own,f.path FROM
         (SELECT own,file,count(*) AS links FROM (${linksBetween.in})
          WHERE own IS NOT NULL AND kind<>(SELECT id FROM word WHERE text='imports') GROUP BY 1,2) g
       CROSS JOIN symbol s ON s.id=g.own AND NOT ${standsForFile("s")}
       CROSS JOIN file f ON f.id=g.file ORDER BY g.own,g.links DESC,f.path`,
    ).iterate(range)) {
      const users = of(row.own as string),
        file = textOf(row.path);
      if (isTestPath(file)) users.tests++;
      else {
        users.first ??= file;
        users.files++;
      }
    }
    for (const row of statement(
      store,
      `SELECT DISTINCT ${symbolId("s")} AS own FROM link l
       CROSS JOIN symbol s ON s.id=l.target AND NOT ${standsForFile("s")}
       WHERE ${within("l.id")} AND ${within("l.target")} AND l.source IS NOT l.target AND ${counted}`,
    ).iterate(range))
      of(row.own as string).isHere = true;
    return found;
  });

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
       FROM (SELECT file,other,own,kind,class,count(*) AS links FROM (${linksBetween[direction]})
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
  /** What is used of libraries, as it is written, the most used first. */
  libraryNames: string[];
} =>
  read(store, (rows) => {
    if (!rows.analysed) return { counts: [], open: [], libraryNames: [] };
    const range = bounds(store, path);
    return {
      libraryNames: statement(
        store,
        `SELECT l.name FROM link l CROSS JOIN word k ON k.id=l.kind
         WHERE ${within("l.id")} AND ${counted} AND l.target IS NULL AND l.state=1
         GROUP BY l.name ORDER BY max(k.text='calls') DESC,count(*) DESC,min(l.start) LIMIT :limit`,
      )
        .all({ ...range, limit })
        .map((row) => textOf(row.name)),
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
