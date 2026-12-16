// SPDX-License-Identifier: MIT
import type { SqliteGraphStore } from "../graph/store.js";
import { problemStatus } from "../graph/store-schema.js";
import { hasNotes } from "../graph/store-notes.js";

function literalPattern(text: string) {
  return "%" + text.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

export function fileRows(
  store: SqliteGraphStore,
  text: string,
  limit: number,
  problems: boolean,
) {
  store.readCheckpoint?.();
  // Look up the exact path by key even when the substring scan stops early.
  // UNION removes a duplicate. One extra row tells the user to filter.
  // Every file hit carries its indexing problem, if any. Only Problems
  // filters by status, so its scan can use the smaller partial index.
  const filter = problems ? ` ${problemStatus} AND` : "";
  const select = (index = "") =>
    `SELECT path,status FROM graph_files${index} WHERE${filter}`;
  // LIKE folds ASCII without copying each path to lower case. SQLite
  // stops patterns at NUL, limits them to 50,000 bytes by default and
  // can treat distinct Unicode characters as the replacement character.
  const pattern = literalPattern(text);
  const useLike =
    pattern.length <= 50_000 &&
    !text.includes("\0") &&
    /^\p{ASCII}*$/u.test(text);
  const match = useLike
    ? "path LIKE :pattern ESCAPE '\\'"
    : "instr(lower(path),lower(:text))>0";
  const scan = `${select()} (:text='' OR ${match})
                ORDER BY path LIMIT :limit`;
  return store.db
    .prepare(
      text
        ? `${select(store.fileStatusIndex)} path=:text UNION SELECT * FROM (${scan}) ORDER BY path`
        : scan,
    )
    .all({ text, limit, ...(useLike && { pattern }) });
}

// SQLite counts code points from one. Keep the match in view even near
// the end of a long note, and read one extra character to detect clipping.
const before = 32,
  width = 112;
function passage(doc: string) {
  const at = `instr(lower(${doc}),lower(:text))`;
  return `${at} AS matchAt,substr(${doc},max(1,${at}-${before}),${width + 1}) AS passage`;
}

function excerpt(row: Record<string, unknown>) {
  const chars = [...(row.passage as string)];
  return (
    ((row.matchAt as number) > before + 1 ? "…" : "") +
    chars.slice(0, width).join("").replace(/\s+/gu, " ").trim() +
    (chars.length > width ? "…" : "")
  );
}

function result(row: Record<string, unknown>, noteExcerpt: string) {
  return {
    id: row.id as string,
    name: row.name as string,
    kind: row.kind as string,
    file: row.file as string,
    noteExcerpt,
  };
}

export function noteRows(store: SqliteGraphStore, text: string, limit: number) {
  const db = store.db;
  store.readCheckpoint?.();
  const indexed = hasNotes(db);
  if (indexed && [...text].length >= 3)
    return db
      .prepare(
        `SELECT s.id,s.name,s.kind,s.file,${passage("graph_notes.doc")}
         FROM graph_notes JOIN graph_symbols s ON s.id=graph_notes.id
         WHERE graph_notes MATCH :phrase AND matchAt>0 LIMIT :limit`,
      )
      .all({ text, phrase: '"' + text.replaceAll('"', '""') + '"', limit })
      .map((row) => result(row, excerpt(row)));

  // A short query has no trigram. Scan just the notes for up to one
  // page plus one. Edits can change note order, so only use this set if
  // it is complete, and restore declaration order before returning it.
  if (indexed) {
    const matches = db
      .prepare(
        `SELECT id,${passage("doc")} FROM graph_notes
         WHERE matchAt>0 LIMIT :limit`,
      )
      .all({ text, limit: limit + 1 });
    if (!matches.length) return [];
    store.readCheckpoint?.();
    if (matches.length <= limit) {
      const excerpts = new Map(matches.map((row) => [row.id, excerpt(row)]));
      return db
        .prepare(
          `SELECT id,name,kind,file FROM graph_symbols
           WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
        )
        .all(JSON.stringify([...excerpts.keys()]))
        .map((row) => result(row, excerpts.get(row.id)!));
    }
  }
  // Older stores and common matches scan the JSON bodies. Escape for
  // JSON before LIKE so the prefilter keeps quotes and control characters.
  const encoded = JSON.stringify(text).slice(1, -1);
  const like = literalPattern(encoded);
  return db
    .prepare(
      `SELECT id,name,kind,file,${passage("json_extract(body,'$.data.doc')")}
       FROM graph_symbols WHERE body LIKE :like ESCAPE '\\'
         AND matchAt>0 LIMIT :limit`,
    )
    .all({ text, like, limit })
    .map((row) => result(row, excerpt(row)));
}
