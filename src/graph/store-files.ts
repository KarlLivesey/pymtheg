// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { compare, takeChecked, validateResult } from "./identity.js";
import { count } from "./work.js";
import { fileSummaryIndex } from "./store-schema.js";
import { leftOutInBody } from "./store-view.js";
import { recordStoredSize } from "./stored-size.js";
import type {
  ContextFile,
  FactsText,
  FailedFile,
  GraphFile,
  GraphSymbol,
  Json,
  ResolutionFile,
} from "./types.js";

/**
 * Every read decodes a fresh, independent record. Decoded files are never
 * kept: a whole-graph cache held every source text and parse result for
 * the life of the store (C-2).
 */
export function decodeFile(body: string): GraphFile {
  count("store.fileRecordsDecoded");
  const bytes = Buffer.byteLength(body);
  count("store.fileRecordBytesDecoded", bytes);
  const file = JSON.parse(body) as GraphFile;
  recordStoredSize(file, bytes);
  return file;
}

/** Each stored path's module and result, the result as JSON text. */
export function factsText(
  db: DatabaseSync,
  paths: readonly string[],
): FactsText[] {
  const select = db.prepare(
    "SELECT json_extract(body,'$.module') AS module,json_extract(body,'$.result') AS result FROM graph_files WHERE path=?",
  );
  const facts: FactsText[] = [];
  for (const path of [...new Set(paths)].sort(compare)) {
    const row = select.get(path);
    if (row)
      facts.push({
        path,
        module: row.module as string,
        result: row.result as string,
      });
  }
  count("store.factsTextRead", facts.length);
  return facts;
}

/**
 * The stored records of these paths without their results' symbols and
 * links (empty arrays), in path order: the rest is decoded as stored.
 */
export function lightFiles(
  db: DatabaseSync,
  paths: readonly string[],
): GraphFile[] {
  const select = db.prepare(
    "SELECT json_set(body,'$.result.symbols',json('[]'),'$.result.links',json('[]')) AS body FROM graph_files WHERE path=?",
  );
  const files: GraphFile[] = [];
  for (const path of [...new Set(paths)].sort(compare)) {
    const row = select.get(path);
    if (row) files.push(decodeFile(row.body as string));
  }
  count("store.lightRecordsRead", files.length);
  return files;
}

/** The stored record of one file, decoded. */
export function readFile(
  db: DatabaseSync,
  path: string,
): GraphFile | undefined {
  const row = db.prepare("SELECT body FROM graph_files WHERE path=?").get(path);
  return row ? decodeFile(row.body as string) : undefined;
}

/** A clean context file (manifest or lockfile) in the snapshot. */
export function cleanContext(db: DatabaseSync, path: string): boolean {
  return (
    db
      .prepare(
        "SELECT json_extract(body,'$.status') AS status FROM graph_contexts WHERE path=?",
      )
      .get(path)?.status === "clean"
  );
}

/** Gives the writes that make the stored context files these, or none when
 * they are. The caller runs them in its transaction. */
export function contextWrites(
  db: DatabaseSync,
  files: readonly ContextFile[],
): (() => void) | undefined {
  // This writer stores JSON.stringify(file) verbatim. Compare one stored
  // body at a time without decoding and cloning every context again.
  const changed = new Map(
    files.map((file) => [file.path, JSON.stringify(file)]),
  );
  if (changed.size !== files.length) throw Error("Duplicate context file");
  const removed: string[] = [];
  const rows = db.prepare("SELECT path,body FROM graph_contexts");
  for (const row of rows.iterate()) {
    const path = row.path as string;
    const body = changed.get(path);
    if (body === undefined) removed.push(path);
    else if (body === row.body) changed.delete(path);
  }
  if (!changed.size && !removed.length) return undefined;
  removed.sort(compare);
  return () => {
    const remove = db.prepare("DELETE FROM graph_contexts WHERE path=?");
    const insert = db.prepare(
      "INSERT INTO graph_contexts VALUES (?,?) ON CONFLICT(path) DO UPDATE SET body=excluded.body",
    );
    for (const path of removed) remove.run(path);
    for (const [path, body] of changed) insert.run(path, body);
  };
}

/** Checks a file before its write; its result only where the indexer has not
 * just checked that very object. */
export function validateFile(file: GraphFile): void {
  if (
    !file.path ||
    file.path.startsWith("/") ||
    file.path.includes("\\") ||
    file.path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw Error("Expected project-relative POSIX path");
  if (takeChecked(file.text, file.result)) return;
  count("store.resultsChecked");
  validateResult(file.text, file.result);
}

export function resolutionFiles(
  db: DatabaseSync,
  linkKinds: readonly string[],
  paths?: readonly string[],
): ResolutionFile[] {
  return db
    .prepare(
      `SELECT path,status,body ->> '$.module' AS module,
      body -> '$.result.data' AS facts,body -> '$.result.diagnostics' AS diagnostics,
      (SELECT json_group_array(json(value) ORDER BY key)
       FROM json_each(f.body,'$.result.links')
       WHERE value ->> '$.kind' IN (SELECT value FROM json_each(?))) AS links
      FROM graph_files f ${paths ? "WHERE path IN (SELECT value FROM json_each(?))" : ""} ORDER BY path`,
    )
    .all(
      JSON.stringify(linkKinds),
      ...(paths ? [JSON.stringify([...new Set(paths)])] : []),
    )
    .map((row) => {
      const diagnostics = row.diagnostics as string;
      const links = row.links as string;
      const facts = typeof row.facts === "string" ? row.facts : undefined;
      const bytes =
        Buffer.byteLength(diagnostics) +
        Buffer.byteLength(links) +
        Buffer.byteLength(facts ?? "");
      count("store.resolutionFileProjectionRows");
      count("store.resolutionFileProjectionBytes", bytes);
      return {
        path: row.path as string,
        module: row.module as string,
        result: {
          status: row.status as ResolutionFile["result"]["status"],
          diagnostics: JSON.parse(
            diagnostics,
          ) as ResolutionFile["result"]["diagnostics"],
          links: JSON.parse(links) as ResolutionFile["result"]["links"],
          ...(facts === undefined
            ? {}
            : {
                data: JSON.parse(facts) as Json,
              }),
        },
      };
    });
}
/** Path, module and status of every stored file, without decoding records. */
export function fileSummaries(db: DatabaseSync): {
  path: string;
  module: string;
  status: GraphFile["result"]["status"];
  hash: string;
  version: string;
}[] {
  return db
    .prepare(
      `SELECT path,status,json_extract(body,'$.module') AS module,
          json_extract(body,'$.hash') AS hash,json_extract(body,'$.version') AS version
        FROM graph_files ORDER BY path`,
    )
    .all()
    .map((row) => ({
      path: row.path as string,
      module: row.module as string,
      status: row.status as GraphFile["result"]["status"],
      hash: row.hash as string,
      version: row.version as string,
    }))
    .sort((a, b) => compare(a.path, b.path));
}
/**
 * Whether file row `f` is a cacheable parse failure: failed with content,
 * and marked under the hash, module and version it is stored with. Every
 * value it reads is in the graph_file_summary index.
 */
const cacheableFailure = `f.status='failed'
        AND p.hash=json_extract(f.body,'$.hash')
        AND p.module=json_extract(f.body,'$.module')
        AND p.version=json_extract(f.body,'$.version')
        AND coalesce(json_extract(f.body,'$.result.failureKind'),'content')='content'`;
export function isParseFailure(db: DatabaseSync, path: string): boolean {
  return !!db
    .prepare(
      `SELECT p.path FROM graph_parse_failures p
        JOIN graph_files f${fileSummaryIndex(db)} ON f.path=p.path
        WHERE p.path=? AND ${cacheableFailure}`,
    )
    .get(path);
}
export function failedFiles(db: DatabaseSync): FailedFile[] {
  return db
    .prepare("SELECT body FROM graph_files WHERE status='failed' ORDER BY path")
    .all()
    .map((row) => {
      const file = decodeFile(row.body as string);
      const first = file.result.diagnostics[0]!;
      return {
        path: file.path,
        language: file.module,
        reason: first.message,
        ...(first.range === undefined ? {} : { range: first.range }),
      };
    })
    .sort((a, b) => compare(a.path, b.path));
}
/** Each path's symbols, as `findSymbols({ file })` returns them. */
export function symbolsOfFiles(
  db: DatabaseSync,
  paths: readonly string[],
): Map<string, GraphSymbol[]> {
  const select = db.prepare(
    "SELECT body FROM graph_symbols WHERE file=? ORDER BY id",
  );
  return new Map(
    [...new Set(paths)].map((path) => [
      path,
      select
        .all(path)
        .map((row) => JSON.parse(row.body as string) as GraphSymbol),
    ]),
  );
}
/** Whether any indexed file lies under `folder` (a project-relative path). */
export function hasFilesUnder(db: DatabaseSync, folder: string): boolean {
  // The project root ("") holds every file.
  if (!folder) return !!db.prepare("SELECT 1 FROM graph_files LIMIT 1").get();
  // Paths under "a/b" sort between "a/b/" and "a/b0" ("0" follows "/").
  return !!db
    .prepare("SELECT 1 FROM graph_files WHERE path >= ? AND path < ? LIMIT 1")
    .get(folder + "/", folder + "0");
}
/** Command preflight reads metadata without returning source text or parse facts. */
export function fileInventory(db: DatabaseSync, path?: string) {
  const one = path === undefined ? [] : [path];
  // The cacheable failures in one read of the failure markers, each
  // compared with its file's summary in the covering index.
  const cacheable = new Set(
    db
      .prepare(
        `SELECT p.path AS path FROM graph_parse_failures p
        JOIN graph_files f${fileSummaryIndex(db)} ON f.path=p.path
        WHERE ${cacheableFailure}${path === undefined ? "" : " AND p.path=?"}`,
      )
      .all(...one)
      .map((row) => row.path as string),
  );
  return db
    .prepare(
      `SELECT path,status,json_extract(body,'$.hash') AS hash,
      json_extract(body,'$.module') AS module,json_extract(body,'$.version') AS version,
      json_extract(body,'$.result.failureKind') AS failureKind,
      json_extract(body,'$.result.diagnostics[0]') AS diagnostic,
      ${leftOutInBody} AS leftOut
      FROM graph_files ${path === undefined ? "" : "WHERE path=?"} ORDER BY path`,
    )
    .all(...one)
    .map((row) => ({
      path: row.path as string,
      hash: row.hash as string,
      module: row.module as string,
      version: row.version as string,
      status: row.status as GraphFile["result"]["status"],
      failureKind: row.failureKind as string | null,
      diagnostic:
        row.diagnostic === null
          ? null
          : (JSON.parse(
              row.diagnostic as string,
            ) as GraphFile["result"]["diagnostics"][number]),
      ...(row.leftOut !== null && { leftOut: row.leftOut as string }),
      cacheable: cacheable.has(row.path as string),
    }));
}
/** The context files that name others, or are named (`namedContexts`), alone:
 * a project can have many thousands that do neither. */
export function namingContexts(db: DatabaseSync): ContextFile[] {
  return db
    .prepare(
      `SELECT body FROM graph_contexts
        WHERE instr(body,'"followedBy":') OR instr(body,'"ignored":')
          OR instr(body,'"missingContexts":')`,
    )
    .all()
    .map((row) => JSON.parse(row.body as string) as ContextFile);
}
export function contextInventory(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT path,json_extract(body,'$.hash') AS hash,
      json_extract(body,'$.status') AS status,json_extract(body,'$.diagnostics[0]') AS diagnostic,
      json_extract(body,'$.dependency') AS dependency,
      json_extract(body,'$.followedBy') AS followedBy,
      json_extract(body,'$.ignored') AS ignored,
      json_extract(body,'$.missingContexts') AS missingContexts
      FROM graph_contexts ORDER BY path`,
    )
    .all()
    .map((row) => ({
      path: row.path as string,
      hash: row.hash as string,
      status: row.status as ContextFile["status"],
      ...(typeof row.dependency === "string" && {
        dependency: JSON.parse(row.dependency) as NonNullable<
          ContextFile["dependency"]
        >,
      }),
      ...(typeof row.followedBy === "string" && {
        followedBy: row.followedBy,
      }),
      ...(row.ignored && { ignored: true as const }),
      ...(typeof row.missingContexts === "string" && {
        missingContexts: JSON.parse(row.missingContexts) as string[],
      }),
      diagnostic:
        row.diagnostic === null
          ? null
          : (JSON.parse(
              row.diagnostic as string,
            ) as ContextFile["diagnostics"][number]),
    }));
}
export function fileSnapshot(
  db: DatabaseSync,
  path: string,
): { text: string; hash: string } | undefined {
  const row = db
    .prepare(
      "SELECT json_extract(body,'$.text') AS text,json_extract(body,'$.hash') AS hash FROM graph_files WHERE path=?",
    )
    .get(path);
  return row
    ? { text: row.text as string, hash: row.hash as string }
    : undefined;
}
