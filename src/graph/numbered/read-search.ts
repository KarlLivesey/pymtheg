// SPDX-License-Identifier: MIT
// Studio's searches and folder levels over a graph stored by number
// (store-search.ts and store-folders.ts say what each answer is).
import { MEMBER_KINDS, matchFiles, noteQuery } from "../store-search.js";
import type * as search from "../store-search.js";
import { STRUCTURE } from "../store-rollup.js";
import { folderRange, type FolderRollup } from "../store-folders.js";
import { fileOfKey, firstKey } from "./keys.js";
import {
  holdState,
  readEach,
  read,
  rowsOf,
  symbolId,
  type Rows,
} from "./read.js";
import { linkStates } from "./schema.js";
import { statement, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

/** The folder to search, and whether it holds so many of the declarations
 * that going through them all by name costs less than file by file. */
export function folderSearch(
  store: NumberedStore,
  dir: string,
): ReturnType<typeof search.folderSearch> {
  const range = folderRange(dir);
  let wide: boolean | undefined;
  const broad = () =>
    (wide ??= read(
      store,
      (rows) =>
        rows.analysed &&
        !!statement(
          store,
          `SELECT 1 WHERE (SELECT coalesce(sum(r.symbols),0) FROM file f JOIN result r ON r.id=f.id
             WHERE f.path>=:prefix AND f.path<:end)*4>(SELECT count(*) FROM symbol)`,
        ).get(range),
    ));
  return { range, broad };
}

const KEYS = firstKey(1);
/** Generated, or a member that no declaration holds: nobody's result. */
const anonymous = "coalesce(json_extract(s.data,'$.anonymous'),0)";
/** The declarations `s` with their file `f` inside `path`, gone through file
 * by file for a small part of the project, or else as `s` is found. */
function declarationsIn(rows: Rows, path: search.SearchPath) {
  const byFile = typeof path !== "string" && ("file" in path || !path.broad());
  const kind = "CROSS JOIN word k ON k.id=s.kind";
  const joins = `CROSS JOIN file f ON f.id=${fileOfKey("s.id")} ${kind}`;
  const every = `${rows.symbol} s ${joins}`;
  return {
    byFile,
    joins,
    every,
    from: byFile
      ? `file f CROSS JOIN ${rows.symbol} s ON s.id>=f.id*${KEYS} AND s.id<(f.id+1)*${KEYS} ${kind}`
      : every,
    filter:
      typeof path === "string"
        ? path && " AND instr(lower(f.path),lower(:path))>0"
        : "file" in path
          ? " AND f.path=:file"
          : " AND f.path>=:prefix AND f.path<:end",
    values:
      typeof path === "string"
        ? { ...(path && { path }) }
        : "file" in path
          ? { file: textColumn(path.file) }
          : path.range,
  };
}

/** Every tier from one state of the database: a caller goes on to the next
 * only when it needs more names. */
export const nameTiers = (
  store: NumberedStore,
  text: string,
  limit: number,
  path: search.SearchPath,
): ReturnType<typeof search.nameTiers> =>
  readEach(store, (rows) => tiersOf(store, rows, text, limit, path));
function* tiersOf(
  store: NumberedStore,
  rows: Rows,
  text: string,
  limit: number,
  path: search.SearchPath,
): Generator<string[], void, unknown> {
  const place = declarationsIn(rows, path);
  const tier = (
    scan: "every" | "from",
    where: string,
    order: string,
    take = limit,
    asked: Record<string, string | Uint8Array> = { text },
  ) =>
    statement(
      store,
      `SELECT ${symbolId("s")} AS id,k.text IN (${MEMBER_KINDS}) AS member FROM ${place[scan]}
       WHERE ${where}${place.filter} AND NOT ${anonymous} ORDER BY ${order} LIMIT :take`,
    ).all({ ...asked, take, ...place.values });
  const ids = (found: Record<string, unknown>[]) =>
    found.map((row) => row.id as string);
  // The orders of the indexes that the store in use takes its pages from.
  const byName =
    path && typeof path === "string" ? "f.path,s.public" : "s.public";
  const exact =
    typeof path === "string" ? "f.path,s.public" : "s.name,s.public";

  // Compared as it is stored, a name can be one that SQL text cannot hold.
  const whole = { whole: textColumn(text) };
  yield ids(tier("every", "s.name=:whole", exact, limit, whole));
  yield ids(
    tier(
      "every",
      "(s.identity=:whole OR s.identity IS NULL AND s.name=:whole)",
      exact,
      limit,
      whole,
    ),
  );
  yield ids(
    tier(
      "every",
      "s.name>=:text AND s.name<:text||char(1114111)",
      `s.name,${byName}`,
    ),
  );

  const contains = "instr(lower(s.name),lower(:text))>0";
  const byKind = `s.name,k.text,${byName}`;
  // Both of the last tiers from one pass, until one of them must be full.
  const first: string[] = [];
  const members: string[] = [];
  for (const row of tier("from", contains, byKind, 2 * limit - 1)) {
    const found = row.member ? members : first;
    found.push(row.id as string);
    if (found.length === limit) break;
  }
  // A page of members may hide preferred declarations further on.
  yield members.length === limit
    ? ids(
        tier("from", `${contains} AND k.text NOT IN (${MEMBER_KINDS})`, byKind),
      )
    : first;
  // When the cutoff matters, take exactly the usual page by name.
  yield first.length + members.length >= limit
    ? ids(tier("from", contains, `s.name,${byName}`))
    : members;
}

export const matchingFiles = (
  store: NumberedStore,
  text: string,
  limit: number,
  filter: search.FileFilter = {},
): search.FileMatch[] =>
  read(store, ({ result }) => {
    const files = `(SELECT f.path,r.status,json_extract(r.diagnostics,'$[0].message') AS message
      FROM file f CROSS JOIN ${result} r ON r.id=f.id)`;
    return matchFiles(
      store.db,
      {
        files,
        exact: files,
        messages: (alias) => `${files} ${alias}`,
        message: "message",
      },
      text,
      limit,
      filter,
    );
  });

export const matchingNotes = (
  store: NumberedStore,
  text: string,
  limit: number,
  shown: readonly string[],
  path: search.SearchPath,
): ReturnType<typeof search.matchingNotes> =>
  read(store, (rows) => {
    const place = declarationsIn(rows, path);
    const doc = "json_extract(s.data,'$.doc')";
    const { passage, result } = noteQuery;
    // The notes index holds every declaration with a note, and finds a phrase
    // of three characters or more.
    const phrase = [...text].length >= 3;
    const from =
      rows.analysed && !place.byFile
        ? `note n CROSS JOIN symbol s ON s.id=n.rowid ${place.joins} WHERE ${phrase ? "note MATCH :phrase" : "1"}`
        : `${place.from} WHERE s.data LIKE '%"doc":%'`;
    return statement(
      store,
      `SELECT ${symbolId("s")} AS id,s.name,k.text AS kind,f.path AS file,${passage(doc)}
       FROM ${from} AND matchAt>0${place.filter}
         ${shown.length ? `AND ${symbolId("s")} NOT IN (SELECT value FROM json_each(:shown))` : ""}
       ORDER BY s.id LIMIT :limit`,
    )
      .all({
        text,
        limit,
        ...place.values,
        ...(shown.length && { shown: JSON.stringify(shown) }),
        ...(rows.analysed &&
          !place.byFile &&
          phrase && { phrase: `"${text.replaceAll('"', '""')}"` }),
      })
      .map((row) => result({ ...row, name: textOf(row.name) }));
  });

/** The totals per file and pair of files that folder levels are read from.
 * Which tables they are is asked anew for each level: one may be read before
 * a first index finishes and the next one after. */
export const currentRollup = (store: NumberedStore): FolderRollup => ({
  db: store.db,
  hold: () => holdState(store),
  get files() {
    return rowsOf(store).analysed
      ? "(SELECT f.path,r.symbols FROM file f CROSS JOIN result r ON r.id=f.id)"
      : `(SELECT f.path,(SELECT count(*) FROM parsed_symbol s
           WHERE s.id>=f.id*${KEYS} AND s.id<(f.id+1)*${KEYS}) AS symbols FROM file f)`;
  },
  get pairs() {
    return rowsOf(store).analysed
      ? `(SELECT a.path AS src,b.path AS dst,k.text AS kind,
           CASE p.state ${linkStates.map((name, i) => `WHEN ${i} THEN '${name}'`).join(" ")} ELSE 'all-of' END AS class,p.links AS n
         FROM file_pair p JOIN file a ON a.id=p.src JOIN word k ON k.id=p.kind LEFT JOIN file b ON b.id=p.dst)`
      : `(SELECT f.path AS src,NULL AS dst,l.value->>'kind' AS kind,'unresolved' AS class,1 AS n
         FROM file f JOIN parsed_file p ON p.id=f.id JOIN json_each(p.links) l WHERE l.value->>'kind'<>'${STRUCTURE}')`;
  },
});
