// SPDX-License-Identifier: MIT
// Studio's searches of the graph: declarations by name in tiers, files by
// path or problem, and declarations by their notes. Each reads one page.
import type { DatabaseSync } from "node:sqlite";
import { plainText } from "../shared/search-match.js";
import type { SqliteGraphStore } from "./store-connection.js";
import { folderRange } from "./store-folders.js";
import { hasNotes } from "./store-notes.js";

/** Kinds searched after the others: what a declaration holds, not declares. */
export const MEMBER_KINDS = [
  "parameter",
  "property",
  "field",
  "variable",
  "variant",
  "getter",
  "setter",
]
  .map((kind) => `'${kind}'`)
  .join(",");

/** A path fragment across the project, the open file or the folder range. */
export type SearchPath =
  | string
  | { file: string }
  | ReturnType<typeof folderSearch>;

/** Probe the file index only when a scan is needed. For a folder holding
 * over a quarter of the declarations, prefer scans in result order.
 * Gaps in rowids can only make us choose the file range more often. */
export function folderSearch(store: SqliteGraphStore, dir: string) {
  const range = folderRange(dir);
  let wide: boolean | undefined;
  function broad() {
    if (wide === undefined) {
      store.readCheckpoint?.();
      wide = !!store.db
        .prepare(
          `SELECT 1 FROM graph_symbols WHERE file>=:prefix AND file<:end
           LIMIT 1 OFFSET (SELECT coalesce(max(rowid),0)/4 FROM graph_symbols)`,
        )
        .get(range);
    }
    return wide;
  }
  return { range, broad };
}

function scanByFile(path: SearchPath) {
  return typeof path !== "string" && ("file" in path || !path.broad());
}

function pathFilter(path: SearchPath) {
  if (typeof path !== "string")
    return "file" in path
      ? " AND file=:file"
      : " AND file>=:prefix AND file<:end";
  return path ? " AND instr(lower(file),lower(:path))>0" : "";
}

function pathParameters(path: SearchPath) {
  if (typeof path !== "string") return "file" in path ? path : path.range;
  return path ? { path } : {};
}

/** Ids of the declarations whose name matches, best tier first. Read only
 * the next tier needed to fill the result page. */
export function* nameTiers(
  store: SqliteGraphStore,
  text: string,
  limit: number,
  path: SearchPath,
) {
  const db = store.db;
  // Apply the path before every cutoff. Only filtered scans need the
  // wider covering indexes that include the declaration's file.
  const filter = pathFilter(path);
  const params = { text, ...pathParameters(path) };
  function prepare(sql: string) {
    store.readCheckpoint?.();
    // During the first index, fall back to the table until the indexes exist.
    try {
      return db.prepare(sql);
    } catch (error) {
      if (!/no such index/.test(String(error))) throw error;
      return db.prepare(sql.replace(/INDEXED BY \w+/, ""));
    }
  }
  function read(sql: string, order = "") {
    return prepare(`${sql}${filter}${order} LIMIT :limit`)
      .all({ ...params, limit })
      .map((row) => row.id as string);
  }

  const order = typeof path !== "string" ? " ORDER BY name,id" : "";
  yield read("SELECT id FROM graph_symbols WHERE name=:text", order);
  yield read(
    "SELECT id FROM graph_symbols WHERE json_extract(body,'$.identity')=:text",
    order,
  );
  yield read(
    "SELECT id FROM graph_symbols WHERE name>=:text AND name<:text||char(1114111)",
    order,
  );

  const contains = "instr(lower(name),lower(:text))>0";
  const preferred = `kind NOT IN (${MEMBER_KINDS})`;
  if (scanByFile(path)) {
    // Read preferred names first in their usual order. When the whole
    // result fits, the detail lookup orders the remaining IDs for us.
    const rows = prepare(
      `SELECT id,${preferred} AS preferred
       FROM graph_symbols WHERE ${contains}${filter}
       ORDER BY preferred DESC,name,kind,id LIMIT :limit`,
    ).all({ ...params, limit });
    const first: string[] = [];
    const members: string[] = [];
    for (const row of rows)
      (row.preferred ? first : members).push(row.id as string);
    yield first;
    // At the cutoff, the final tier needs its own order across all kinds.
    if (rows.length === limit)
      yield read(`SELECT id FROM graph_symbols WHERE ${contains}`, order);
    else yield members;
    return;
  }

  const suffix = path ? "_file" : "";
  // Read both substring tiers together until one fills. The kind index
  // already gives the preferred tier in its usual order. For a short
  // result the other tier fits too, regardless of its index order.
  const byKind = `FROM graph_symbols INDEXED BY graph_symbol_name_kind${suffix}`;
  // Folder ties are broken by id, even when the index groups them by file.
  const byKindOrder = typeof path === "string" ? "" : " ORDER BY name,kind,id";
  const first: string[] = [];
  const members: string[] = [];
  // One of the two tiers must fill by this point. Bound the sort even
  // when many files declare the same name and kind.
  const rows = prepare(
    `SELECT id,${preferred} AS preferred ${byKind} WHERE ${contains}${filter}${byKindOrder}
     LIMIT :scanLimit`,
  );
  for (const row of rows.iterate({ ...params, scanLimit: 2 * limit - 1 })) {
    const tier = row.preferred ? first : members;
    tier.push(row.id as string);
    if (tier.length === limit) break;
  }

  // A page of members may hide preferred declarations further on.
  if (members.length === limit)
    yield read(
      `SELECT id ${byKind} WHERE ${contains} AND ${preferred}`,
      byKindOrder,
    );
  else yield first;

  // When the cutoff matters, take exactly the usual page by name and ID.
  if (first.length + members.length >= limit)
    yield read(
      `SELECT id FROM graph_symbols INDEXED BY graph_symbol_name${suffix} WHERE ${contains}`,
      order,
    );
  else yield members;
}

function literalPattern(text: string) {
  return "%" + text.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

/** The files whose path holds the text, in path order, all of them or those in
 * a folder. A file with exactly this path is always among them. */
export const matchingFiles = (
  store: SqliteGraphStore,
  text: string,
  limit: number,
  folder?: string,
): { path: string }[] => {
  store.readCheckpoint?.();
  return matchFiles(
    store.db,
    "graph_files",
    `graph_files${store.fileStatusIndex}`,
    text,
    limit,
    folder,
  );
};

/** A path as names are compared, for the searches of a connection. */
export const withPlainPaths = (db: DatabaseSync) =>
  db.function("pym_plain", { deterministic: true }, (path) =>
    typeof path === "string" ? plainText(path) : null,
  );

/** `matchingFiles` over the tables of either layout: what has every file's
 * `path`, and the same for looking up one. */
export function matchFiles(
  db: DatabaseSync,
  files: string,
  exact: string,
  text: string,
  limit: number,
  folder: string | undefined,
): { path: string }[] {
  // As names are compared: `cafe` finds `café.ts`. The scan asks only of a
  // path with a letter outside ASCII for its plain letters.
  const plain = plainText(text);
  // Look up the exact path by key even when the substring scan stops early.
  // UNION removes a duplicate. Both are kept to the folder before the limit.
  const range = folder ? folderRange(folder) : undefined;
  const within = range ? " path>=:prefix AND path<:end AND" : "";
  const select = (from: string) => `SELECT path FROM ${from} WHERE${within}`;
  // LIKE folds ASCII without copying each path to lower case. SQLite
  // stops patterns at NUL, limits them to 50,000 bytes by default and
  // can treat distinct Unicode characters as the replacement character.
  const pattern = literalPattern(plain);
  const useLike =
    pattern.length <= 50_000 &&
    !plain.includes("\0") &&
    /^\p{ASCII}*$/u.test(plain);
  const isPlain = "instr(pym_plain(path),:plain)>0";
  const match = useLike
    ? `(path LIKE :pattern ESCAPE '\\' OR (octet_length(path)<>length(path) AND ${isPlain}))`
    : isPlain;
  return db
    .prepare(
      `${select(exact)} path=:text
       UNION SELECT * FROM (${select(files)} ${match} ORDER BY path LIMIT :limit)
       ORDER BY path`,
    )
    .all({ text, limit, plain, ...range, ...(useLike && { pattern }) })
    .map((row) => ({ path: row.path as string }));
}

/** The files whose path ends with this one, the shortest first. */
export const filesEndingWith = (
  store: SqliteGraphStore,
  path: string,
  limit: number,
): { path: string }[] => {
  store.readCheckpoint?.();
  return endingFiles(store.db, "graph_files", path, limit);
};
/** `filesEndingWith` over the table of either layout. */
export const endingFiles = (
  db: DatabaseSync,
  files: string,
  path: string,
  limit: number,
) =>
  db
    .prepare(
      `SELECT path FROM ${files} WHERE substr(path,-length(:end))=:end
       ORDER BY length(path),path LIMIT :limit`,
    )
    .all({ end: "/" + path, limit })
    .map((row) => ({ path: row.path as string }));

// SQLite counts code points from one. Keep the match in view even near
// the end of a long note, and read one extra character to detect clipping.
const before = 32,
  width = 112;
function passage(doc: string) {
  const at = `instr(lower(${doc}),lower(:text))`;
  return `${at} AS matchAt,substr(${doc},max(1,${at}-${before}),${width + 1}) AS passage`;
}

// UTF-16 length is an upper bound on the number of code points. For
// longer passages, count code points across newlines as SQLite does.
const prefix = new RegExp(`^.{0,${width}}`, "su");
function searchExcerpt(passage: string, matchAt: number) {
  const visible = passage.length <= width ? passage : prefix.exec(passage)![0];
  return (
    (matchAt > before + 1 ? "…" : "") +
    visible.replace(/\s+/gu, " ").trim() +
    (visible.length < passage.length ? "…" : "")
  );
}

/** How a note's passage is read and shown, in either layout. */
export const noteQuery = { passage, result: noteResult };

const noteSymbols = `SELECT id,name,kind,file,${passage("json_extract(body,'$.data.doc')")}
                     FROM graph_symbols`;

function noteResult(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    name: row.name as string,
    kind: row.kind as string,
    file: row.file as string,
    noteExcerpt: searchExcerpt(row.passage as string, row.matchAt as number),
  };
}

/** Declarations whose note holds the text, except those already `shown`. */
export function matchingNotes(
  store: SqliteGraphStore,
  text: string,
  limit: number,
  shown: readonly string[],
  path: SearchPath,
) {
  const db = store.db;
  store.readCheckpoint?.();
  // Names already shown must not take up places on the note page.
  const unseen = (id: string) =>
    shown.length
      ? ` AND ${id} NOT IN (SELECT value FROM json_each(:shown))`
      : "";
  const params = {
    text,
    limit,
    ...(shown.length && { shown: JSON.stringify(shown) }),
  };
  const filter = pathFilter(path);
  const byPath = pathParameters(path);
  // A single file can go straight to its declarations. Across a folder
  // use the notes index when it can look up the phrase.
  const indexed =
    (typeof path === "string" || !("file" in path)) && hasNotes(db);
  if (indexed && [...text].length >= 3)
    return db
      .prepare(
        `SELECT s.id,s.name,s.kind,s.file,${passage("graph_notes.doc")}
         FROM graph_notes JOIN graph_symbols s ON s.id=graph_notes.id
         WHERE graph_notes MATCH :phrase AND matchAt>0${unseen("graph_notes.id")}${filter} LIMIT :limit`,
      )
      .all({
        ...params,
        ...byPath,
        phrase: '"' + text.replaceAll('"', '""') + '"',
      })
      .map(noteResult);

  const byFile = scanByFile(path);
  // A short query has no trigram. Collect a bounded set of matching IDs
  // so a few pages of notes need no scan of all the declaration bodies.
  // If the first page fills early enough to predict a full buffer, switch
  // to the body scan straight away. Row numbers only guide that choice:
  // edits move notes, so only a complete set can be put in declaration order.
  if (indexed && !byFile) {
    const capacity = 128;
    const rows = db.prepare(
      `SELECT id, rowid <= (SELECT rowid FROM graph_notes ORDER BY rowid DESC LIMIT 1)
                          * :limit / ${capacity} AS early
       FROM graph_notes WHERE instr(lower(doc),lower(:text))>0${unseen("id")}
       ORDER BY rowid LIMIT ${capacity}`,
    );
    const ids: string[] = [];
    let complete = true;
    for (const row of rows.iterate(params)) {
      ids.push(row.id as string);
      if (ids.length === capacity || (ids.length === limit && row.early)) {
        complete = false;
        break;
      }
    }
    if (!ids.length) return [];
    store.readCheckpoint?.();
    // The notes index has no file column. Filter the complete set of
    // IDs at the declaration lookup, before taking the first page.
    if (complete)
      return db
        .prepare(
          `${noteSymbols} WHERE id IN (SELECT value FROM json_each(:ids))
           AND matchAt>0${filter} ORDER BY rowid LIMIT :limit`,
        )
        .all({ ids: JSON.stringify(ids), text, limit, ...byPath })
        .map(noteResult);
  }
  if (typeof path !== "string") {
    // On a broad range read in row order and stop as soon as the page fills.
    const scan = byFile ? "" : " NOT INDEXED";
    return db
      .prepare(
        `${noteSymbols}${scan} WHERE 1${filter} AND matchAt>0${unseen("id")}
         ORDER BY rowid LIMIT :limit`,
      )
      .all({ ...params, ...byPath })
      .map(noteResult);
  }
  // Older stores and common matches scan the JSON bodies. Escape for
  // JSON before LIKE so the prefilter keeps quotes and control characters.
  const encoded = JSON.stringify(text).slice(1, -1);
  const like = literalPattern(encoded);
  return db
    .prepare(
      `${noteSymbols} WHERE body LIKE :like ESCAPE '\\'
         AND matchAt>0${unseen("id")}${filter} LIMIT :limit`,
    )
    .all({ ...params, ...byPath, like })
    .map(noteResult);
}
