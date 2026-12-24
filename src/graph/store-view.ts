// SPDX-License-Identifier: MIT
// What a view of one file or one declaration shows of the graph: the file's
// status and declarations, its links counted by the declaration and file at
// each end, and one example of a link that did not resolve. Counts are SQL
// aggregates of the node's own links; no link is decoded or listed.
import { leftOutOf, type LeftOut } from "./left-out.js";
import type { SqliteGraphStore } from "./store-connection.js";
import { linkEnd } from "./store-link-ends.js";
import { STRUCTURE } from "./store-rollup.js";
import { fileSummaryIndex, prepared, problemStatus } from "./store-schema.js";
import { queryLimit } from "./store-symbols.js";

/**
 * How a counted link reaches its target. `resolved`: one target.
 * `all-of`: a complete set of several targets that are all real (each one
 * gets the link).
 */
export type EdgeClass = "resolved" | "all-of";
/** Links that reach no declaration of the project. */
export type OpenClass = "unresolved" | "library";
export type LinkClass = EdgeClass | OpenClass;
/** A declaration by id, or a file by path. */
export type NodeRef =
  | { type: "symbol"; id: string }
  | { type: "file"; path: string };

/** The file symbol stands for the file itself. Go and Rust give it
 * the key "file", TypeScript and JavaScript "module". A real declaration
 * can have the same range and even the same kind (an inline Rust module). */
const FILE_SYMBOL =
  "kind IN ('file','module') AND json_extract(body,'$.key') IN ('file','module')";

/** Match the expression stored in the summary index to avoid reading source. */
const diagnostic = "json_extract(body,'$.result.diagnostics[0]')";
export const firstDiagnostic = `json_extract(${diagnostic},'$.message')`;

/** `leftOutOf` for a stored record. */
export const leftOutInBody = `CASE WHEN instr(body,'"leftOut":true') THEN
  ${leftOutOf("json_extract(body,'$.result.diagnostics')")} END`;

/** A file's module and status, with the first problem of one that has any,
 * and what is left out of it on purpose. */
export interface FileState {
  module: string;
  status: string;
  diagnostic: string | null;
  diagnosticStart: number | null;
  leftOut: string | null;
}
export function fileState(
  store: SqliteGraphStore,
  path: string,
): FileState | undefined {
  store.readCheckpoint?.();
  const db = store.db;
  return db
    .prepare(
      `SELECT status,json_extract(body,'$.module') AS module,
         CASE WHEN status IN ('failed','partial') THEN
           ${firstDiagnostic}
         END AS diagnostic,
         CASE WHEN status IN ('failed','partial') THEN
           json_extract(${diagnostic},'$.range.start')
         END AS diagnosticStart,
         ${leftOutInBody} AS leftOut
       FROM graph_files${fileSummaryIndex(db)} WHERE path=?`,
    )
    .get(path) as FileState | undefined;
}

/** The files that were read in part on purpose, if there are any. */
export function leftOutFiles(store: SqliteGraphStore): LeftOut | undefined {
  store.readCheckpoint?.();
  const { files, remark } = store.db
    .prepare(
      `SELECT count(*) AS files,min(remark) AS remark FROM (
         SELECT ${leftOutInBody} AS remark FROM graph_files)
       WHERE remark IS NOT NULL`,
    )
    .get() as { files: number; remark: string };
  return files ? { files, remark } : undefined;
}

/** The nearest failed or partial files before and after `path`, in path order. */
export function adjacentProblems(
  store: SqliteGraphStore,
  path: string,
): { previous: string | null; next: string | null } {
  store.readCheckpoint?.();
  const files = `FROM graph_files WHERE ${problemStatus}`;
  return store.db
    .prepare(
      `SELECT
         (SELECT path ${files} AND path<:path ORDER BY path DESC LIMIT 1) AS previous,
         (SELECT path ${files} AND path>:path ORDER BY path LIMIT 1) AS next`,
    )
    .get({ path }) as { previous: string | null; next: string | null };
}

export interface FileDeclaration {
  id: string;
  name: string;
  identity: string;
  kind: string;
  start: number;
  end: number;
  /** Local to the declaration that holds it. */
  scoped: boolean;
  doc: string | null;
}
/** A file's declarations, without the one that stands for the file itself. */
export function fileDeclarations(
  store: SqliteGraphStore,
  path: string,
): FileDeclaration[] {
  store.readCheckpoint?.();
  return store.db
    .prepare(
      // One parse of each body for all the fields read from it.
      `SELECT id,name,kind,json_extract(body,'$.identity','$.range.start',
        '$.range.end','$.data.scoped','$.data.doc') AS fields
       FROM graph_symbols WHERE file=? AND NOT (${FILE_SYMBOL})`,
    )
    .all(path)
    .map((row) => {
      const [identity, start, end, scoped, doc] = JSON.parse(
        row.fields as string,
      ) as [string, number, number, unknown, string | null];
      return {
        id: row.id as string,
        name: row.name as string,
        identity,
        kind: row.kind as string,
        start: Number(start),
        end: Number(end),
        scoped: !!scoped,
        doc,
      };
    });
}
/** The documentation of the file itself. */
export function fileNote(store: SqliteGraphStore, path: string): string | null {
  store.readCheckpoint?.();
  const row = store.db
    .prepare(
      `SELECT json_extract(body,'$.data.doc') AS doc FROM graph_symbols
       WHERE file=? AND ${FILE_SYMBOL} LIMIT 1`,
    )
    .get(path);
  return (row?.doc as string | null | undefined) ?? null;
}

/** The names to show for these declarations, in no particular order. */
export function declarationLabels(
  store: SqliteGraphStore,
  ids: readonly string[],
): { id: string; name: string; kind: string; file: string }[] {
  store.readCheckpoint?.();
  return store.db
    .prepare(
      `SELECT id,name,kind,file,json_extract(body,'$.identity') AS identity
       FROM graph_symbols WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids))
    .map((row) => ({
      id: row.id as string,
      name: (row.identity as string | null) || (row.name as string),
      kind: row.kind as string,
      file: row.file as string,
    }));
}

/**
 * The links written in a file that reach the project, counted by the
 * declaration they are in and what they reach: a declaration (`target`) of
 * this file, or another file as a whole (`target` is null).
 */
export function linksFromFile(
  store: SqliteGraphStore,
  path: string,
): Iterable<{
  source: string | null;
  target: string | null;
  file: string;
  kind: string;
  class: EdgeClass;
  count: number;
}> {
  store.readCheckpoint?.();
  return store.db
    .prepare(
      `SELECT l.source AS source,CASE WHEN t.file=:path THEN t.id END AS target,
         t.file AS file,l.kind AS kind,'resolved' AS class,count(*) AS count
       FROM graph_links l JOIN graph_symbols t ON t.id=l.target
       WHERE l.file=:path AND l.kind<>'${STRUCTURE}' GROUP BY l.source,2,t.file,l.kind
       UNION ALL
       SELECT l.source,CASE WHEN t.file=:path THEN t.id END,t.file,l.kind,'all-of',count(*)
       FROM graph_links l
       JOIN graph_candidates c ON c.link=l.id JOIN graph_symbols t ON t.id=c.symbol
       WHERE l.file=:path AND +l.target IS NULL AND +l.resolution='resolved' AND l.kind<>'${STRUCTURE}'
       GROUP BY l.source,t.id,l.kind`,
    )
    .iterate({ path }) as ReturnType<typeof linksFromFile>;
}

/** The links into a file's declarations from other files, by how each reaches its target. */
const intoFile = `FROM graph_symbols t JOIN graph_links l ON ${linkEnd("l.target", "t.id")}
    WHERE t.file=:path AND l.file<>:path AND l.kind<>'${STRUCTURE}'`;
const intoFileAllOf = `FROM graph_symbols t JOIN graph_candidates c ON c.symbol=t.id
    JOIN graph_links l ON l.id=c.link
    WHERE t.file=:path AND l.file<>:path AND l.kind<>'${STRUCTURE}'`;

/** The files with the most links into `path`, and how many files have any. */
export function filesLinkingTo(
  store: SqliteGraphStore,
  path: string,
  limit: number,
): { busiest: string[]; total: number } {
  store.readCheckpoint?.();
  queryLimit(limit);
  const rows = store.db
    .prepare(
      `SELECT file,sum(n) AS n,count(*) OVER () AS files FROM
       (SELECT l.file AS file,count(*) AS n ${intoFile} GROUP BY l.file
        UNION ALL SELECT l.file,count(*) ${intoFileAllOf} GROUP BY l.file)
       GROUP BY file ORDER BY n DESC,file LIMIT ${limit}`,
    )
    .all({ path });
  return {
    busiest: rows.map((row) => row.file as string),
    total: Number(rows[0]?.files ?? 0),
  };
}

/**
 * The links into a file's declarations, counted by declaration and by each
 * file of `from`; those of every other file are counted together (`file` is
 * null).
 */
export function linksIntoFile(
  store: SqliteGraphStore,
  path: string,
  from: readonly string[],
): Iterable<{
  file: string | null;
  target: string;
  kind: string;
  class: EdgeClass;
  count: number;
}> {
  store.readCheckpoint?.();
  const listed = "l.file IN (SELECT value FROM json_each(:from))";
  return store.db
    .prepare(
      `SELECT l.file AS file,t.id AS target,l.kind AS kind,'resolved' AS class,count(*) AS count
       ${intoFile} AND ${listed} GROUP BY l.file,t.id,l.kind
       UNION ALL SELECT l.file,t.id,l.kind,'all-of',count(*)
       ${intoFileAllOf} AND ${listed} GROUP BY l.file,t.id,l.kind
       UNION ALL SELECT NULL,t.id,l.kind,'resolved',count(*)
       ${intoFile} AND NOT ${listed} GROUP BY t.id,l.kind
       UNION ALL SELECT NULL,t.id,l.kind,'all-of',count(*)
       ${intoFileAllOf} AND NOT ${listed} GROUP BY t.id,l.kind`,
    )
    .iterate({ path, from: JSON.stringify(from) }) as ReturnType<
    typeof linksIntoFile
  >;
}

/** A file's links that reach no declaration of the project, counted. */
export function openLinksOfFile(
  store: SqliteGraphStore,
  path: string,
): {
  source: string | null;
  kind: string;
  class: OpenClass;
  count: number;
}[] {
  store.readCheckpoint?.();
  return store.db
    .prepare(
      `SELECT l.source AS source,l.kind AS kind,
        CASE WHEN l.resolution='unresolved' THEN 'unresolved' ELSE 'library' END AS class,
        count(*) AS count FROM graph_links l
       WHERE l.file=? AND l.kind<>'${STRUCTURE}' AND +l.target IS NULL
         AND NOT EXISTS (SELECT 1 FROM graph_candidates c WHERE c.link=l.id)
       GROUP BY 1,2,3`,
    )
    .all(path) as ReturnType<typeof openLinksOfFile>;
}

export interface FanCount {
  direction: "in" | "out";
  kind: string;
  class: LinkClass;
  count: number;
}

/** How a link reaches its target, as SQL over `l`. */
const linkClass = `CASE WHEN l.target IS NOT NULL THEN 'resolved'
  WHEN l.resolution='unresolved' THEN 'unresolved'
  WHEN EXISTS (SELECT 1 FROM graph_candidates c WHERE c.link=l.id) THEN 'all-of'
  ELSE 'library' END`;

/** A node's links out and in, counted. A file's are those to and from others. */
export function linkFan(store: SqliteGraphStore, node: NodeRef): FanCount[] {
  store.readCheckpoint?.();
  const [out, into] =
    node.type === "symbol"
      ? [
          `SELECT l.kind AS kind,${linkClass} AS class,count(*) AS n FROM graph_links l
           WHERE ${linkEnd("l.source", ":node")} AND l.kind<>'${STRUCTURE}' GROUP BY kind,class`,
          `SELECT kind,'resolved' AS class,count(*) AS n FROM graph_links
           WHERE ${linkEnd("target", ":node")} AND kind<>'${STRUCTURE}' GROUP BY kind
           UNION ALL
           SELECT l.kind,'all-of',count(*) FROM graph_candidates c
           JOIN graph_links l ON l.id=c.link
           WHERE c.symbol=:node AND l.kind<>'${STRUCTURE}' GROUP BY l.kind`,
        ]
      : [
          `SELECT l.kind AS kind,${linkClass} AS class,count(*) AS n FROM graph_links l
           LEFT JOIN graph_symbols t ON t.id=l.target
           WHERE l.file=:node AND l.kind<>'${STRUCTURE}' AND (t.file IS NULL OR t.file<>:node)
           GROUP BY l.kind,class`,
          `SELECT l.kind AS kind,'resolved' AS class,count(*) AS n FROM graph_symbols t
           JOIN graph_links l ON ${linkEnd("l.target", "t.id")}
           WHERE t.file=:node AND l.file<>:node AND l.kind<>'${STRUCTURE}' GROUP BY l.kind
           UNION ALL
           SELECT l.kind,'all-of',count(DISTINCT l.id) FROM graph_symbols t
           JOIN graph_candidates c ON c.symbol=t.id JOIN graph_links l ON l.id=c.link
           WHERE t.file=:node AND l.file<>:node AND l.kind<>'${STRUCTURE}' GROUP BY l.kind`,
        ];
  const read = (sql: string, direction: FanCount["direction"]) =>
    store.db
      .prepare(sql)
      .all({ node: node.type === "symbol" ? node.id : node.path })
      .map((row) => ({
        direction,
        kind: row.kind as string,
        class: row.class as LinkClass,
        count: Number(row.n),
      }));
  return [...read(out, "out"), ...read(into, "in")];
}

const linkedSql = (links: string) =>
  `SELECT other AS id,kind,class,count(*) AS count FROM (${links})
   WHERE other<>:id GROUP BY other,kind,class ORDER BY count DESC,other`;
// Built once: a focus reads the links of many declarations.
const linkedDeclarationsSql = {
  out: linkedSql(
    `SELECT l.target AS other,l.kind AS kind,'resolved' AS class FROM graph_links l
     WHERE ${linkEnd("l.source", ":id")} AND l.target IS NOT NULL AND l.kind<>'${STRUCTURE}'
     UNION ALL SELECT c.symbol,l.kind,'all-of' FROM graph_links l
     JOIN graph_candidates c ON c.link=l.id WHERE ${linkEnd("l.source", ":id")} AND l.kind<>'${STRUCTURE}'`,
  ),
  in: linkedSql(
    `SELECT l.source AS other,l.kind AS kind,'resolved' AS class FROM graph_links l
     WHERE ${linkEnd("l.target", ":id")} AND l.source IS NOT NULL AND l.kind<>'${STRUCTURE}'
     UNION ALL SELECT l.source,l.kind,'all-of' FROM graph_candidates c
     JOIN graph_links l ON l.id=c.link
     WHERE c.symbol=:id AND l.source IS NOT NULL AND l.kind<>'${STRUCTURE}'`,
  ),
};
/** The declarations `id` links to (`out`) or is linked from (`in`), busiest first. */
export function linkedDeclarations(
  store: SqliteGraphStore,
  id: string,
  direction: "out" | "in",
  limit: number,
): { id: string; kind: string; class: EdgeClass; count: number }[] {
  store.readCheckpoint?.();
  queryLimit(limit);
  // Written out, not bound: SQLite plans this better when it knows the limit.
  const sql = `${linkedDeclarationsSql[direction]} LIMIT ${limit}`;
  return prepared(store.db, sql).all({ id }) as ReturnType<
    typeof linkedDeclarations
  >;
}

/** One link of a node, as an example of why links like it did not resolve. */
export interface LinkExample {
  /** The declaration that contains the link; null when it is the file's own. */
  source: string | null;
  /** The key of `source` within its file. */
  owner: string | null;
  /** The target as written. */
  name: string;
  start: number;
}
const linksOf = (node: NodeRef) =>
  node.type === "symbol" ? linkEnd("l.source", ":node") : "l.file=:node";
const nodeKey = (node: NodeRef) =>
  node.type === "symbol" ? node.id : node.path;

/** A node's first link into a Cargo crate whose source was not downloaded. */
export function missingCrateSource(
  store: SqliteGraphStore,
  node: NodeRef,
): (LinkExample & { crate: string }) | undefined {
  store.readCheckpoint?.();
  // The import may be renamed. Use the recorded Cargo target for the crate
  // name and skip the synthetic file owner when offering a declaration jump.
  return store.db
    .prepare(
      `SELECT CASE WHEN json_extract(l.body,'$.sourceKey')<>'file' THEN l.source END AS source,
              json_extract(l.body,'$.sourceKey') AS owner,
              json_extract(l.body,'$.targetName') AS name,
              json_extract(l.body,'$.range.start') AS start, t.unit AS crate
       FROM graph_links l JOIN graph_library_targets t ON t.link=l.id
       WHERE ${linksOf(node)}
       AND +l.resolution='library' AND l.kind<>'${STRUCTURE}'
       AND json_extract(l.body,'$.data.uncertainty')='dependency-not-downloaded'
       AND t.role='target' AND t.ecosystem='cargo' AND t.symbol IS NULL
       ORDER BY start,l.id LIMIT 1`,
    )
    .get({ node: nodeKey(node) }) as ReturnType<typeof missingCrateSource>;
}

/** Why a Go or TypeScript link has no target, where a user can act on it. */
export type UnresolvedReason =
  | "qualifier-package-unproven"
  | "dependency-not-downloaded"
  | "missing-global-types"
  | "missing-module"
  | "unresolved-alias";
/** A node's first unresolved link with such a reason. */
export function unresolvedExample(
  store: SqliteGraphStore,
  node: NodeRef,
  module: "go" | "typescript",
): (LinkExample & { specifier: string; reason: UnresolvedReason }) | undefined {
  store.readCheckpoint?.();
  // Go records why an import is uncertain on the open set of targets.
  const go = module === "go";
  const recorded = go ? "$.data.open.reason" : "$.data.reason";
  // Only the module link has the specifier. Its imported bindings can
  // carry the same reason with an unrelated target name such as "default".
  const match = go
    ? "reason IN ('qualifier-package-unproven','dependency-not-downloaded')"
    : `(reason='missing-global-types' OR
        (l.kind='imports' AND reason IN ('missing-module','unresolved-alias')
         AND typeof(specifier)='text'))`;
  // Keep the lookup on the source or file index, not all unresolved links.
  return store.db
    .prepare(
      `SELECT l.source AS source,json_extract(l.body,'$.sourceKey') AS owner,
              json_extract(l.body,'$.data.specifier') AS specifier,
              json_extract(l.body,'$.targetName') AS name,
              json_extract(l.body,'$.range.start') AS start,
              json_extract(l.body,'${recorded}') AS reason
       FROM graph_links l WHERE ${linksOf(node)}
       AND +l.resolution='unresolved' AND l.kind<>'${STRUCTURE}'
       AND ${match}
       ORDER BY ${go ? "" : "(reason='missing-global-types') DESC,"}start,l.id LIMIT 1`,
    )
    .get({ node: nodeKey(node) }) as ReturnType<typeof unresolvedExample>;
}
