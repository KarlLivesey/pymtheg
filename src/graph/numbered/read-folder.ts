// SPDX-License-Identifier: MIT
// What a folder's page asks of the graph beside the counted pairs of files:
// the names that others use, and how many files could not be read.
import { folderBounds } from "../store-folders.js";
import { problemStatus } from "../store-schema.js";
import { bounds } from "./link-sql.js";
import { read } from "./read.js";
import { linksBetween } from "./read-ties.js";
import { statement, type NumberedStore } from "./store.js";
import { textOf } from "./text.js";

/** How many files under a folder were read in part or not at all. */
export const problemFilesUnder = (store: NumberedStore, dir: string): number =>
  read(store, (rows) => {
    const { values, inside } = folderBounds(dir);
    const count = statement(
      store,
      `SELECT count(*) AS n FROM ${rows.result} r CROSS JOIN file f ON f.id=r.id WHERE ${problemStatus} AND ${inside("f.path")}`,
    );
    // Nothing of it is counted by the folder's width.
    count.setAllowUnknownNamedParameters(true);
    return Number(count.get(values)!.n);
  });

/** The first of them by path, each with what was said of it. */
export const problemsUnder = (
  store: NumberedStore,
  dir: string,
  limit: number,
): { path: string; status: "failed" | "partial"; said: string | null }[] =>
  read(store, (rows) => {
    const { values, inside } = folderBounds(dir);
    const some = statement(
      store,
      `SELECT f.path,r.status,json_extract(r.diagnostics,'$[0].message') AS said FROM ${rows.result} r CROSS JOIN file f ON f.id=r.id
       WHERE ${problemStatus} AND ${inside("f.path")} ORDER BY f.path LIMIT :limit`,
    );
    some.setAllowUnknownNamedParameters(true);
    return some.all({ ...values, limit }).map((row) => ({
      path: textOf(row.path),
      status: row.status as "failed" | "partial",
      said: row.said as string | null,
    }));
  });

/** What other files use of the declarations that stand at the top of a file,
 * by declaration and by the file it is used from. */
export interface UsedDeclaration {
  id: number;
  name: string;
  file: string;
  links: number;
}
export const usedDeclarations = (
  store: NumberedStore,
  path: string,
): UsedDeclaration[] =>
  read(store, (rows) =>
    rows.analysed
      ? statement(
          store,
          `SELECT s.id,s.name,f.path,g.links
           FROM (SELECT own,file,count(*) AS links FROM (${linksBetween.in}) GROUP BY 1,2) g
           CROSS JOIN symbol s ON s.id=g.own CROSS JOIN file f ON f.id=g.file CROSS JOIN word k ON k.id=s.kind
           WHERE s.identity IS NULL AND k.text NOT IN ('file','module') AND json_extract(s.data,'$.scoped') IS NOT 1`,
        )
          .all(bounds(store, path))
          .map((row) => ({
            id: Number(row.id),
            name: textOf(row.name),
            file: textOf(row.path),
            links: Number(row.links),
          }))
      : [],
  );
