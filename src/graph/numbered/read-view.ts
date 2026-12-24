// SPDX-License-Identifier: MIT
// What Studio shows of one file or one declaration (store-view.ts says what
// each answer is). Counts are of the links as decided; until a first index
// finishes, every link is open.
import type { SQLInputValue } from "node:sqlite";
import { compare } from "../identity.js";
import { leftOutOf, type LeftOut } from "../left-out.js";
import { STRUCTURE } from "../store-rollup.js";
import { queryLimit } from "../store-symbols.js";
import type * as view from "../store-view.js";
import { problemStatus } from "../store-schema.js";
import { fileOfKey, firstKey } from "./keys.js";
import { linkId, openLinks } from "./link-rows.js";
import {
  symbolsNamed,
  idList,
  fileKeys,
  besideSymbols,
  fileOf,
  wordAt,
  read,
  symbolAt,
  symbolId,
  type Rows,
} from "./read.js";
import { fileNumber, statement, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

export const fileState = (
  store: NumberedStore,
  path: string,
): view.FileState | undefined =>
  read(store, (rows) => {
    const row = statement(
      store,
      `SELECT r.status,m.text AS module,json_extract(r.diagnostics,'$[0].message') AS diagnostic,
         json_extract(r.diagnostics,'$[0].range.start') AS start,
         ${leftOutOf("r.diagnostics")} AS leftOut
       FROM file f JOIN ${rows.result} r ON r.id=f.id JOIN word m ON m.id=f.module WHERE f.path=?`,
    ).get(textColumn(path));
    if (!row) return undefined;
    const clean = row.status === "clean";
    return {
      module: textOf(row.module),
      status: row.status as string,
      diagnostic: clean ? null : (row.diagnostic as string | null),
      diagnosticStart: clean ? null : (row.start as number | null),
      leftOut: row.leftOut as string | null,
    };
  });

/** The files that were read in part on purpose, if there are any. */
export const leftOutFiles = (store: NumberedStore): LeftOut | undefined =>
  read(store, (rows) => {
    const { files, remark } = statement(
      store,
      `SELECT count(*) AS files,min(remark) AS remark FROM (
         SELECT ${leftOutOf("diagnostics")} AS remark
         FROM ${rows.result}) WHERE remark IS NOT NULL`,
    ).get() as { files: number; remark: string };
    return files ? { files, remark } : undefined;
  });

export const adjacentProblems = (store: NumberedStore, path: string) =>
  read(store, (rows) => {
    const problems = `FROM ${rows.result} r CROSS JOIN file f ON f.id=r.id WHERE ${problemStatus}`;
    return statement(
      store,
      `SELECT (SELECT max(f.path) ${problems} AND f.path<?1) AS previous,
         (SELECT min(f.path) ${problems} AND f.path>?1) AS next`,
    ).get(textColumn(path)) as ReturnType<typeof view.adjacentProblems>;
  });

/** The symbol that stands for the file itself. */
const FILE_SYMBOL =
  "k.text IN ('file','module') AND s.key IN ('file','module')";
export const fileDeclarations = (
  store: NumberedStore,
  path: string,
): view.FileDeclaration[] =>
  read(store, (rows) =>
    statement(
      store,
      `SELECT ${symbolId("s")} AS id,s.name,s.identity,k.text AS kind,s.start,s.stop,
         json_extract(s.data,'$.scoped') AS scoped,json_extract(s.data,'$.doc') AS doc
       FROM ${rows.symbol} s ${besideSymbols} WHERE s.id>=? AND s.id<? AND NOT (${FILE_SYMBOL}) ORDER BY s.public`,
    )
      .all(...fileKeys(fileNumber(store, path) ?? -1))
      .map((row) => ({
        id: row.id as string,
        name: textOf(row.name),
        identity: textOf(row.identity ?? row.name),
        kind: textOf(row.kind),
        start: Number(row.start),
        end: Number(row.stop),
        scoped: !!row.scoped,
        doc: row.doc as string | null,
      })),
  );
export const fileNote = (store: NumberedStore, path: string): string | null =>
  read(store, (rows) => {
    const row = statement(
      store,
      `SELECT json_extract(s.data,'$.doc') AS doc FROM ${rows.symbol} s ${besideSymbols}
       WHERE s.id>=? AND s.id<? AND ${FILE_SYMBOL} LIMIT 1`,
    ).get(...fileKeys(fileNumber(store, path) ?? -1));
    return (row?.doc as string | null | undefined) ?? null;
  });
export const declarationLabels = (
  store: NumberedStore,
  ids: readonly string[],
): ReturnType<typeof view.declarationLabels> =>
  read(store, (rows) =>
    statement(
      store,
      `SELECT named.value AS id,s.id AS symbol,coalesce(s.identity,s.name) AS name,s.kind FROM ${symbolsNamed(rows)}`,
    )
      .all(idList(ids))
      .map((row) => ({
        id: row.id as string,
        name: textOf(row.name),
        kind: wordAt(store, row.kind),
        file: fileOf(store, rows, Number(row.symbol)).path,
      })),
  );

/** Every link counts here but `contains`, which records nesting. */
const counted = `l.kind IS NOT (SELECT id FROM word WHERE text='${STRUCTURE}')`;
const membersOf = "link l CROSS JOIN candidate c ON c.link=l.id";
type Named = Record<string, SQLInputValue>;
/** The rows of grouped links `g`, with the text of what they name by number
 * and the public ids of their `source` and `target`. */
const groupedLinks = (
  store: NumberedStore,
  groups: string,
  order: string,
  values: Named,
) =>
  statement(
    store,
    `SELECT ${symbolId("s")} AS source,${symbolId("t")} AS target,f.path AS file,k.text AS kind,g.class,g.count,g.target AS targetKey
     FROM (${groups}) g CROSS JOIN word k ON k.id=g.kind LEFT JOIN file f ON f.id=g.file
     LEFT JOIN symbol s ON s.id=g.source LEFT JOIN symbol t ON t.id=g.target ORDER BY ${order}`,
  )
    .all(values)
    .map((row) => ({
      source: row.source as string | null,
      target: row.target as string | null,
      targetKey: Number(row.targetKey),
      file: row.file === null ? null : textOf(row.file),
      kind: textOf(row.kind),
      class: row.class as view.LinkClass,
      count: Number(row.count),
    }));
/** One target before a set of several. */
const singleFirst = "g.class='all-of'";
/** Bounds of a file's rows, by name: SQLite takes named or placed values. */
function bounds(store: NumberedStore, path: string) {
  const file = fileNumber(store, path) ?? -1;
  return { first: firstKey(file), end: firstKey(file + 1) };
}
const within = (key: string) => `${key}>=:first AND ${key}<:end`;

export const linksFromFile = (
  store: NumberedStore,
  path: string,
): ReturnType<typeof view.linksFromFile> =>
  read(store, (rows) => {
    if (!rows.analysed) return [];
    const range = bounds(store, path);
    return groupedLinks(
      store,
      `SELECT l.source,CASE WHEN ${within("l.target")} THEN l.target END AS target,${fileOfKey("l.target")} AS file,l.kind,'resolved' AS class,count(*) AS count
       FROM link l WHERE ${within("l.id")} AND l.target IS NOT NULL AND ${counted} GROUP BY 1,2,3,4
       UNION ALL SELECT l.source,c.symbol,${fileOfKey("c.symbol")},l.kind,'all-of',count(*)
       FROM ${membersOf} WHERE ${within("l.id")} AND l.target IS NULL AND ${counted} GROUP BY l.source,c.symbol,l.kind`,
      `${singleFirst},s.public,t.public,f.path,k.text`,
      range,
    ).map(({ source, target, targetKey, file, kind, class: reach, count }) => ({
      source,
      // Another file is counted as a whole.
      target: targetKey >= range.first && targetKey < range.end ? target : null,
      file: file!,
      kind,
      class: reach as view.EdgeClass,
      count,
    }));
  });

/** The links into a file's symbols from other files, `t` the symbol's key. */
const intoFile = `SELECT ${fileOfKey("l.id")} AS file,l.target AS target,l.kind,'resolved' AS class FROM link l
    WHERE ${within("l.target")} AND NOT (${within("l.id")}) AND ${counted}
  UNION ALL SELECT ${fileOfKey("l.id")},c.symbol,l.kind,'all-of' FROM candidate c CROSS JOIN link l ON l.id=c.link
    WHERE ${within("c.symbol")} AND NOT (${within("l.id")}) AND ${counted}`;
export const filesLinkingTo = (
  store: NumberedStore,
  path: string,
  limit: number,
): { busiest: string[]; total: number } =>
  read(store, (rows) => {
    queryLimit(limit);
    if (!rows.analysed) return { busiest: [], total: 0 };
    const found = statement(
      store,
      `SELECT f.path,g.n,count(*) OVER () AS files FROM (SELECT file,count(*) AS n FROM (${intoFile}) GROUP BY file) g
       JOIN file f ON f.id=g.file ORDER BY g.n DESC,f.path LIMIT ${limit}`,
    ).all(bounds(store, path));
    return {
      busiest: found.map((row) => textOf(row.path)),
      total: Number(found[0]?.files ?? 0),
    };
  });
export const linksIntoFile = (
  store: NumberedStore,
  path: string,
  from: readonly string[],
): ReturnType<typeof view.linksIntoFile> =>
  read(store, (rows) => {
    if (!rows.analysed) return [];
    const listed = from.flatMap((file) => fileNumber(store, file) ?? []);
    return groupedLinks(
      store,
      `SELECT NULL AS source,CASE WHEN file IN (SELECT value FROM json_each(:from)) THEN file END AS file,
         target,kind,class,count(*) AS count FROM (${intoFile}) GROUP BY 2,3,4,5`,
      `g.file IS NULL,${singleFirst},f.path,t.public,k.text`,
      { ...bounds(store, path), from: JSON.stringify(listed) },
    ).map(({ file, target, kind, class: reach, count }) => ({
      file,
      target: target!,
      kind,
      class: reach as view.EdgeClass,
      count,
    }));
  });

/** Counts the open links of a parsed file by what `key` gives. */
function countOpen(
  store: NumberedStore,
  rows: Rows,
  path: string,
  keep: (source: string | null) => boolean = () => true,
) {
  const counts = new Map<
    string,
    { source: string | null; kind: string; class: "unresolved"; count: number }
  >();
  for (const { sourceId: source, kind } of openLinks(store, rows, path)) {
    if (kind === STRUCTURE || !keep(source)) continue;
    const key = JSON.stringify([source, kind]);
    const known = counts.get(key);
    if (known) known.count++;
    else counts.set(key, { source, kind, class: "unresolved", count: 1 });
  }
  // As SQL orders them: the file's own links, which have no source, first.
  return [...counts.values()].sort(
    (a, b) =>
      compare(a.source ?? "", b.source ?? "") || compare(a.kind, b.kind),
  );
}
export const openLinksOfFile = (
  store: NumberedStore,
  path: string,
): ReturnType<typeof view.openLinksOfFile> =>
  read(store, (rows) => {
    if (!rows.analysed) return countOpen(store, rows, path);
    return groupedLinks(
      store,
      `SELECT l.source,NULL AS target,NULL AS file,l.kind,CASE l.state WHEN 0 THEN 'unresolved' ELSE 'library' END AS class,count(*) AS count
       FROM link l WHERE ${within("l.id")} AND ${counted} AND l.target IS NULL
         AND (l.state<2 OR NOT EXISTS (SELECT 1 FROM candidate WHERE link=l.id)) GROUP BY 1,4,5`,
      "s.public,k.text,g.class",
      bounds(store, path),
    ).map(({ source, kind, class: reach, count }) => ({
      source,
      kind,
      class: reach as view.OpenClass,
      count,
    }));
  });

/** How a link reaches its target, as SQL over `l`. */
const linkClass = `CASE WHEN l.target IS NOT NULL THEN 'resolved' WHEN l.state=0 THEN 'unresolved'
  WHEN l.state=2 AND EXISTS (SELECT 1 FROM candidate WHERE link=l.id) THEN 'all-of' ELSE 'library' END`;
const fan = {
  symbol: {
    out: `SELECT l.kind,${linkClass} AS class,count(*) AS n FROM link l WHERE l.source=:node AND ${counted} GROUP BY 1,2`,
    in: `SELECT l.kind,'resolved' AS class,count(*) AS n FROM link l WHERE l.target=:node AND ${counted} GROUP BY 1
      UNION ALL SELECT l.kind,'all-of',count(*) FROM candidate c CROSS JOIN link l ON l.id=c.link WHERE c.symbol=:node AND ${counted} GROUP BY 1`,
  },
  file: {
    out: `SELECT l.kind,${linkClass} AS class,count(*) AS n FROM link l
      WHERE ${within("l.id")} AND ${counted} AND (l.target IS NULL OR NOT (${within("l.target")})) GROUP BY 1,2`,
    in: `SELECT l.kind,'resolved' AS class,count(*) AS n FROM link l
      WHERE ${within("l.target")} AND NOT (${within("l.id")}) AND ${counted} GROUP BY 1
      UNION ALL SELECT l.kind,'all-of',count(DISTINCT l.id) FROM candidate c CROSS JOIN link l ON l.id=c.link
      WHERE ${within("c.symbol")} AND NOT (${within("l.id")}) AND ${counted} GROUP BY 1`,
  },
};
export const linkFan = (
  store: NumberedStore,
  node: view.NodeRef,
): view.FanCount[] =>
  read(store, (rows) => {
    const symbol =
      node.type === "symbol" ? symbolAt(store, rows, node.id) : undefined;
    if (node.type === "symbol" && symbol === undefined) return [];
    if (!rows.analysed) {
      const total = new Map<string, view.FanCount>();
      for (const { kind, class: reach, count } of node.type === "symbol"
        ? countOpen(
            store,
            rows,
            fileOf(store, rows, symbol!).path,
            (source) => source === node.id,
          )
        : countOpen(store, rows, node.path)) {
        const known = total.get(kind);
        if (known) known.count += count;
        else total.set(kind, { direction: "out", kind, class: reach, count });
      }
      return [...total.values()].sort((a, b) => (a.kind < b.kind ? -1 : 1));
    }
    return (["out", "in"] as const).flatMap((direction) =>
      statement(
        store,
        `SELECT k.text AS kind,g.class,g.n FROM (${fan[node.type][direction]}) g JOIN word k ON k.id=g.kind
         ORDER BY ${direction === "in" ? `${singleFirst},` : ""}k.text,g.class`,
      )
        .all(
          node.type === "symbol" ? { node: symbol! } : bounds(store, node.path),
        )
        .map((row) => ({
          direction,
          kind: textOf(row.kind),
          class: row.class as view.LinkClass,
          count: Number(row.n),
        })),
    );
  });

const linked = {
  out: `SELECT l.target AS other,l.kind,'resolved' AS class FROM link l WHERE l.source=:id AND l.target IS NOT NULL AND ${counted}
    UNION ALL SELECT c.symbol,l.kind,'all-of' FROM ${membersOf} WHERE l.source=:id AND ${counted}`,
  in: `SELECT l.source AS other,l.kind,'resolved' AS class FROM link l WHERE l.target=:id AND l.source IS NOT NULL AND ${counted}
    UNION ALL SELECT l.source,l.kind,'all-of' FROM candidate c CROSS JOIN link l ON l.id=c.link
    WHERE c.symbol=:id AND l.source IS NOT NULL AND ${counted}`,
};
export const linkedDeclarations = (
  store: NumberedStore,
  id: string,
  direction: "out" | "in",
  limit: number,
): ReturnType<typeof view.linkedDeclarations> =>
  read(store, (rows) => {
    queryLimit(limit);
    const key = symbolAt(store, rows, id);
    if (!rows.analysed || key === undefined) return [];
    return statement(
      store,
      `SELECT ${symbolId("s")} AS id,k.text AS kind,g.class,g.count
       FROM (SELECT other,kind,class,count(*) AS count FROM (${linked[direction]}) WHERE other<>:id GROUP BY 1,2,3) g
       JOIN symbol s ON s.id=g.other JOIN word k ON k.id=g.kind ORDER BY g.count DESC,s.public,k.text,g.class LIMIT ${limit}`,
    )
      .all({ id: key })
      .map((row) => ({
        id: row.id as string,
        kind: textOf(row.kind),
        class: row.class as view.EdgeClass,
        count: Number(row.count),
      }));
  });

/** The first of a node's links that `where` selects, by `order`, then where
 * it is written, then id. */
function firstLink(
  store: NumberedStore,
  node: view.NodeRef,
  columns: string,
  from: string,
  where: string,
  order: string,
) {
  return read(store, (rows) => {
    const range =
      node.type === "file"
        ? fileKeys(fileNumber(store, node.path) ?? -1)
        : [symbolAt(store, rows, node.id) ?? null];
    if (!rows.analysed) return undefined;
    let first: { row: Record<string, unknown>; id: string } | undefined;
    for (const row of statement(
      store,
      `SELECT l.id,l.public,${symbolId("s")} AS source,s.key AS owner,l.name,l.start,${order} AS rank,${columns}
       FROM decided_link l ${from} LEFT JOIN symbol s ON s.id=l.source
       WHERE ${node.type === "file" ? "l.id>=? AND l.id<?" : "l.source=?"} AND ${counted} AND ${where}
       ORDER BY rank,l.start`,
    ).iterate(...range)) {
      if (
        first &&
        (first.row.rank !== row.rank || first.row.start !== row.start)
      )
        break;
      const id = linkId(store, rows, row);
      if (!first || id < first.id) first = { row, id };
    }
    if (!first) return undefined;
    const { row } = first;
    return {
      row,
      example: {
        source: row.source as string | null,
        owner: row.owner === null ? null : textOf(row.owner),
        name: textOf(row.name),
        start: Number(row.start),
      },
    };
  });
}
export function missingCrateSource(
  store: NumberedStore,
  node: view.NodeRef,
): ReturnType<typeof view.missingCrateSource> {
  const found = firstLink(
    store,
    node,
    "y.unit AS crate",
    "JOIN library_use u ON u.link=l.id JOIN library y ON y.id=u.library",
    `l.state=1 AND json_extract(l.data,'$.uncertainty')='dependency-not-downloaded'
       AND y.ecosystem='cargo' AND y.symbol IS NULL`,
    "0",
  );
  if (!found) return undefined;
  const { row, example } = found;
  return {
    ...example,
    source: example.owner === "file" ? null : example.source,
    crate: textOf(row.crate),
  };
}
export function unresolvedExample(
  store: NumberedStore,
  node: view.NodeRef,
  module: "go" | "typescript",
): ReturnType<typeof view.unresolvedExample> {
  const go = module === "go";
  const reason = `json_extract(l.data,'${go ? "$.open.reason" : "$.reason"}')`;
  const specifier = "json_extract(l.data,'$.specifier')";
  const found = firstLink(
    store,
    node,
    `${specifier} AS specifier,${reason} AS reason`,
    "",
    `l.state=0 AND ${
      go
        ? `${reason} IN ('qualifier-package-unproven','dependency-not-downloaded')`
        : `(${reason}='missing-global-types' OR (l.kind=(SELECT id FROM word WHERE text='imports')
             AND ${reason} IN ('missing-module','unresolved-alias') AND typeof(${specifier})='text'))`
    }`,
    go ? "0" : `${reason}<>'missing-global-types'`,
  );
  return (
    found && {
      ...found.example,
      specifier: found.row.specifier as string,
      reason: found.row.reason as view.UnresolvedReason,
    }
  );
}
