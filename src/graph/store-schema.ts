// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { sqlitePrimaryCode } from "../storage/sqlite-errors.js";
import { beginImmediate } from "../storage/write-lock.js";
import { GraphIndexUnborn } from "./store-errors.js";
import { count } from "./work.js";
import {
  markRollup,
  rollupTables,
  rollupTriggers,
  unmarkedRollup,
} from "./store-rollup.js";
import { installNotes } from "./store-notes.js";
import {
  createFirstRunIndexes,
  dropFirstRunIndexes,
  endIndexes,
  firstRunIndexes,
} from "./store-link-ends.js";

/**
 * Resolution derived from the stored target, set-member and library rows
 * (schema 5): one target, or a set of several (graph_candidates and library
 * rows with role 'candidate' hold its members), is resolved; a library
 * target alone is library; nothing is unresolved.
 */
const resolutionOf = (link: string, target: string) => `CASE
  WHEN ${target} IS NOT NULL THEN 'resolved'
  WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=${link})
    OR EXISTS(SELECT 1 FROM graph_library_targets WHERE link=${link} AND role='candidate') THEN 'resolved'
  WHEN EXISTS(SELECT 1 FROM graph_library_targets WHERE link=${link}) THEN 'library'
  ELSE 'unresolved' END`;
/**
 * Library targets (schema 4): one row per link and target. role 'target' is
 * the link's only target (resolution 'library'); 'candidate' is a member of a
 * resolved set of several targets. Rows of their own so uses of a unit or
 * symbol are one index read.
 */
const libraryTables = `CREATE TABLE IF NOT EXISTS graph_library_targets(link TEXT NOT NULL REFERENCES graph_links(id) ON DELETE CASCADE,
  id TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('target','candidate')),kind TEXT NOT NULL,
  ecosystem TEXT NOT NULL,unit TEXT NOT NULL,symbol TEXT,version TEXT,version_source TEXT,evidence TEXT NOT NULL,PRIMARY KEY(link,id));
  CREATE INDEX IF NOT EXISTS graph_library_unit ON graph_library_targets(unit,symbol,link);
  CREATE INDEX IF NOT EXISTS graph_library_id ON graph_library_targets(id,link);
  CREATE TRIGGER IF NOT EXISTS graph_target_changed AFTER UPDATE OF target ON graph_links
  WHEN OLD.target IS NOT NEW.target BEGIN
    UPDATE graph_links SET resolution=${resolutionOf("NEW.id", "NEW.target")} WHERE id=NEW.id;
  END;
  CREATE TRIGGER IF NOT EXISTS graph_candidate_added AFTER INSERT ON graph_candidates BEGIN
    UPDATE graph_links SET resolution='resolved' WHERE id=NEW.link AND target IS NULL AND resolution!='resolved';
  END;
  CREATE TRIGGER IF NOT EXISTS graph_candidate_removed AFTER DELETE ON graph_candidates BEGIN
    UPDATE graph_links SET resolution=${resolutionOf("OLD.link", "target")}
      WHERE id=OLD.link AND resolution IS NOT ${resolutionOf("OLD.link", "target")};
  END;
  CREATE TRIGGER IF NOT EXISTS graph_library_added AFTER INSERT ON graph_library_targets BEGIN
    UPDATE graph_links SET resolution=${resolutionOf("NEW.link", "target")}
      WHERE id=NEW.link AND resolution IS NOT ${resolutionOf("NEW.link", "target")};
  END;
  CREATE TRIGGER IF NOT EXISTS graph_library_removed AFTER DELETE ON graph_library_targets BEGIN
    UPDATE graph_links SET resolution=${resolutionOf("OLD.link", "target")}
      WHERE id=OLD.link AND resolution IS NOT ${resolutionOf("OLD.link", "target")};
  END;`;

// Keep this as OR so SQLite can also use the partial index for status='failed' alone.
export const problemStatus = "(status='failed' OR status='partial')";

/** Every table, index and trigger a writable connection creates when missing. */
const graphTables = `CREATE TABLE IF NOT EXISTS graph_files(path TEXT PRIMARY KEY,body TEXT NOT NULL,status TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_parse_failures(path TEXT PRIMARY KEY REFERENCES graph_files(path) ON DELETE CASCADE,hash TEXT,module TEXT,version TEXT);
  CREATE TABLE IF NOT EXISTS graph_contexts(path TEXT PRIMARY KEY,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_symbols(id TEXT PRIMARY KEY,file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,name TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_links(id TEXT PRIMARY KEY,file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,source TEXT REFERENCES graph_symbols(id) ON DELETE CASCADE,target TEXT REFERENCES graph_symbols(id) ON DELETE SET NULL,kind TEXT NOT NULL,body TEXT NOT NULL,module TEXT NOT NULL,origin TEXT NOT NULL,resolution TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_command_rows(kind TEXT NOT NULL,path TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(kind,path)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS graph_candidates(link TEXT NOT NULL REFERENCES graph_links(id) ON DELETE CASCADE,symbol TEXT NOT NULL REFERENCES graph_symbols(id) ON DELETE CASCADE,kind TEXT NOT NULL,PRIMARY KEY(link,symbol));
  CREATE INDEX IF NOT EXISTS graph_symbol_name ON graph_symbols(name,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_identity ON graph_symbols(json_extract(body,'$.identity'),file,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_name_kind ON graph_symbols(name,kind,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_name_file ON graph_symbols(name,file,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_name_kind_file ON graph_symbols(name,kind,file,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_kind_file ON graph_symbols(kind,file,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_file ON graph_symbols(file,id);
  CREATE INDEX IF NOT EXISTS graph_symbol_kind ON graph_symbols(kind,id);
  CREATE INDEX IF NOT EXISTS graph_link_file ON graph_links(file);
  CREATE INDEX IF NOT EXISTS graph_link_module ON graph_links(module);
  CREATE INDEX IF NOT EXISTS graph_link_resolution ON graph_links(resolution);
  CREATE INDEX IF NOT EXISTS graph_candidate_symbol ON graph_candidates(symbol,kind,link);
  ${libraryTables}
  CREATE INDEX IF NOT EXISTS graph_link_source ON graph_links(source,kind);
  CREATE INDEX IF NOT EXISTS graph_link_target ON graph_links(target,kind);
  CREATE INDEX IF NOT EXISTS graph_file_status ON graph_files(path,status);
  CREATE INDEX IF NOT EXISTS graph_file_problems ON graph_files(path,status) WHERE ${problemStatus};
  CREATE INDEX IF NOT EXISTS graph_file_summary ON graph_files(path,status,json_extract(body,'$.module'),json_extract(body,'$.hash'),json_extract(body,'$.version'),json_extract(body,'$.result.failureKind'),json_extract(body,'$.result.diagnostics[0]'));`;
const graphObjects = [
  ...graphTables.matchAll(
    /CREATE (?:TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/g,
  ),
]
  .map((match) => match[1]!)
  // Checked with the deferred triggers.
  .filter((name) => name !== "graph_target_changed");

/**
 * The declarations' name, kind and identity indexes. No write of an index
 * run reads them (its writes find rows by id and file), and keeping them
 * row by row was most of a declaration insert's cost. A cold index into an
 * empty store drops them with its claim and builds each once, from sorted
 * rows, before its mark is removed. So they are missing only while a run's
 * mark stands, which no published completion does; readers that name one
 * fall back to a scan.
 */
const deferredIndexes = [
  "graph_symbol_name",
  "graph_symbol_identity",
  "graph_symbol_name_kind",
  "graph_symbol_name_file",
  "graph_symbol_name_kind_file",
  "graph_symbol_kind_file",
  "graph_symbol_kind",
];
/**
 * The links' file and module indexes. A cold index's early rows are all of
 * new files, whose writes look up no link. These two are dropped with the
 * ones above and built once the early rows are written, before analysis,
 * whose writes find a file's links through them. The source and target
 * indexes are built as the run finishes; until then small ones serve
 * (store-link-ends.ts). The resolution index stays.
 */
const deferredLinkIndexes = ["graph_link_file", "graph_link_module"];
const allDeferredIndexes = [
  ...deferredIndexes,
  ...deferredLinkIndexes,
  ...endIndexes,
];
const indexDefinitions = (names: readonly string[]) =>
  names
    .map(
      (name) =>
        new RegExp(`CREATE INDEX IF NOT EXISTS ${name} ON [^;]*;`).exec(
          graphTables,
        )![0],
    )
    .join("\n");
const deferredDefinitions = indexDefinitions(allDeferredIndexes);
const deferredLinkDefinitions = indexDefinitions(deferredLinkIndexes);
const endDefinitions = indexDefinitions(endIndexes);

/** The triggers that remove the completion records at any graph write. */
const invalidationTriggers = [
  "graph_files",
  "graph_contexts",
  "graph_symbols",
  "graph_links",
  "graph_candidates",
  "graph_library_targets",
  "graph_parse_failures",
].flatMap((table) =>
  ["INSERT", "UPDATE", "DELETE"].map(
    (event) => `CREATE TRIGGER IF NOT EXISTS graph_index_dirty_${table}_${event}
          AFTER ${event} ON ${table}
          WHEN EXISTS(SELECT 1 FROM graph_meta WHERE key='command-complete')
            OR EXISTS(SELECT 1 FROM graph_meta WHERE key='analysis-complete') BEGIN
            DELETE FROM graph_meta WHERE key IN ('command-complete','analysis-complete'); END;`,
  ),
);
/**
 * The triggers a cold index into an empty store goes without, from its claim
 * until it finishes: they ran for every row, about a third of its write time.
 * It does their work itself: its claim removed the completions that a write
 * invalidates, it writes a link's class with its target, and as it finishes
 * every file is rolled up. They are missing only while a run's mark stands;
 * a run that takes the store over restores them with its claim.
 */
const deferredTriggers = [
  /CREATE TRIGGER IF NOT EXISTS graph_target_changed [\s\S]*?END;\n/.exec(
    libraryTables,
  )![0],
  ...rollupTriggers,
  ...invalidationTriggers,
].map((sql) => ({
  name: /CREATE TRIGGER IF NOT EXISTS (\w+)/.exec(sql)![1]!,
  sql,
}));
/** What an unfinished first index goes without, by name. */
export const deferredObjects: readonly string[] = [
  ...allDeferredIndexes,
  ...deferredTriggers.map(({ name }) => name),
];

/** Drops the deferred indexes and triggers, inside a cold run's claim. */
export function dropDeferred(db: DatabaseSync): void {
  db.exec(
    [
      ...allDeferredIndexes.map((name) => `DROP INDEX ${name};`),
      ...deferredTriggers.map(({ name }) => `DROP TRIGGER IF EXISTS ${name};`),
      createFirstRunIndexes,
      unmarkedRollup,
    ].join("\n"),
  );
}
/** Restores the deferred indexes and triggers that are missing, if any. */
export function restoreDeferred(db: DatabaseSync): void {
  db.exec(`${deferredDefinitions}\n${dropFirstRunIndexes}`);
  restoreTriggers(db);
}
/** Restores the deferred triggers; every file is then to be rolled up. */
export function restoreTriggers(db: DatabaseSync): void {
  const present = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='trigger'")
      .all()
      .map((row) => row.name),
  );
  const missing = deferredTriggers.filter(({ name }) => !present.has(name));
  if (!missing.length) return;
  db.exec([...missing.map(({ sql }) => sql), markRollup].join("\n"));
}
/** Builds the links' deferred indexes that are missing. */
export function restoreLinkIndexes(db: DatabaseSync): void {
  db.exec(deferredLinkDefinitions);
}
/** Builds the full source and target indexes that are missing. */
export function restoreEndIndexes(db: DatabaseSync): void {
  db.exec(`${endDefinitions}\n${dropFirstRunIndexes}`);
}

/**
 * One prepared statement per connection and SQL text, for read paths that
 * consume a statement's result completely before returning (so no use of
 * the same statement is ever open while another starts). Preparing a long
 * query on every call cost more than running it on a plan read.
 */
const preparedByConnection = new WeakMap<
  DatabaseSync,
  Map<string, StatementSync>
>();
export function prepared(db: DatabaseSync, sql: string): StatementSync {
  let statements = preparedByConnection.get(db);
  if (!statements)
    preparedByConnection.set(
      db,
      (statements = new Map<string, StatementSync>()),
    );
  let statement = statements.get(sql);
  if (!statement) statements.set(sql, (statement = db.prepare(sql)));
  return statement;
}

/**
 * Drops `db`'s cached statements before it closes. A node:sqlite statement
 * holds its connection strongly from native code, so a statement still
 * reachable from the connection (this cache, or the store the wrapped
 * `exec` and `prepare` reach) keeps both alive after close: one store per
 * sync, without bound, in a long-running daemon.
 */
export function forgetStatements(db: DatabaseSync): void {
  preparedByConnection.delete(db);
}

/**
 * Counts every SQL statement this connection executes (C-22 observation:
 * `store.sqlStatements`). The statements and their results are unchanged.
 */
export function countStatements(
  db: DatabaseSync,
  written: (rows: number, meta: boolean) => void,
): DatabaseSync {
  const prepare = db.prepare.bind(db);
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    count("store.sqlStatements");
    return exec(sql);
  };
  db.prepare = (sql: string, ...rest: unknown[]) => {
    const statement = (prepare as (...args: unknown[]) => StatementSync)(
      sql,
      ...rest,
    );
    // C-62: a statement on graph_meta and the completion record's rows
    // alone changes no graph rows.
    const meta =
      /\bgraph_(?:meta|command_rows)\b/.test(sql) &&
      !/\bgraph_(?!(?:meta|command_rows)\b)\w+/.test(sql);
    for (const method of ["run", "get", "all", "iterate"] as const) {
      const original = statement[method].bind(statement) as (
        ...args: unknown[]
      ) => unknown;
      (statement as unknown as Record<string, unknown>)[method] =
        method === "run"
          ? (...args: unknown[]) => {
              count("store.sqlStatements");
              const result = original(...args) as { changes: number | bigint };
              written(Number(result.changes), meta);
              return result;
            }
          : (...args: unknown[]) => {
              count("store.sqlStatements");
              return original(...args);
            };
    }
    return statement;
  };
  return db;
}

/** The schema this build writes (see createGraphSchema for older ones). */
export const GRAPH_SCHEMA = "6";
/**
 * Schema 6 stores a link's body without what its row holds (store-link-body.ts).
 * A schema 5 body still reads as the same link, so a schema 5 store is
 * read as it is and needs no rewrite.
 */
const readableSchema = (schema: unknown): boolean =>
  schema === GRAPH_SCHEMA || schema === "5";
/** The schema version a graph records, if it records one. */
const graphSchema = (db: DatabaseSync): unknown =>
  db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value;

/** Read the identity without mistaking a failed read for a new index. */
export function readGraphProject(db: DatabaseSync): string {
  let metadata;
  try {
    // createGraphSchema starts with graph_meta and saves the project last.
    if (!db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get())
      throw new GraphIndexUnborn();
    // Read both keys together so a concurrent first index cannot split them.
    metadata = db
      .prepare(
        `SELECT
      (SELECT value FROM graph_meta WHERE key='schema') AS schema,
      (SELECT value FROM graph_meta WHERE key='project') AS project,
      EXISTS(SELECT 1 FROM graph_meta WHERE key<>'schema') AS hasOtherKeys`,
      )
      .get()!;
  } catch (error) {
    // SQLITE_ERROR here means a missing table or column. The opener
    // handles database damage for both readers and writers.
    if (error instanceof Error && sqlitePrimaryCode(error) === 1)
      throw Error(
        `Cannot read graph metadata (${error.message}); rebuild the index`,
        { cause: error },
      );
    throw error;
  }
  const { schema, project, hasOtherKeys } = metadata;
  if (!hasOtherKeys && (schema === null || schema === GRAPH_SCHEMA))
    throw new GraphIndexUnborn();
  if (!readableSchema(schema))
    throw Error("Unsupported graph schema; rebuild the index");
  if (typeof project !== "string")
    throw Error("Graph has no project identity; rebuild the index");
  return project;
}

/**
 * " INDEXED BY graph_file_status" when that covering index exists, else "".
 * Link reads join graph_files only for status, which is stored after the whole
 * file body; without the covering index SQLite walks every body's overflow pages.
 * The planner does not choose the index on its own, so link reads name it.
 * Read-only opens of a graph written before the index existed keep the plain plan.
 */
export function fileStatusIndex(db: DatabaseSync): string {
  return db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='index' AND name='graph_file_status'",
    )
    .get()
    ? " INDEXED BY graph_file_status"
    : "";
}

/**
 * " INDEXED BY graph_file_summary" when that covering index exists, else "":
 * a lookup of one file's summary then reads no file body.
 */
export function fileSummaryIndex(db: DatabaseSync): string {
  return db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='index' AND name='graph_file_summary'",
    )
    .get()
    ? " INDEXED BY graph_file_summary"
    : "";
}

/**
 * A writable open's schema work: creates what is missing and migrates an
 * older schema in place. `migrate` runs one write transaction of the store.
 */
export function createGraphSchema(
  db: DatabaseSync,
  migrate: (action: () => void) => void,
  projectId: string | undefined,
): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS graph_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
  );
  db.prepare(
    `INSERT OR IGNORE INTO graph_meta VALUES ('schema','${GRAPH_SCHEMA}')`,
  ).run();
  const schema = graphSchema(db);
  if (schema !== "3" && schema !== "4" && !readableSchema(schema))
    throw Error("Unsupported graph schema; rebuild the index");
  // Schemas 3 (0.1.0, no library-target table) and 4 stored a third state,
  // a set of possible targets ('ambiguous'). Schema 5 has two: a resolved
  // link has its complete target set, one or several. The old sets cannot
  // be told apart, so they are dropped (unresolved), and the module
  // versions that changed with this schema re-analyse every link.
  if (schema === "5")
    migrate(() =>
      db.exec(
        `UPDATE graph_meta SET value='${GRAPH_SCHEMA}' WHERE key='schema'`,
      ),
    );
  else if (schema !== GRAPH_SCHEMA)
    migrate(() => {
      db.exec(`DROP TRIGGER IF EXISTS graph_target_changed;
              DROP TRIGGER IF EXISTS graph_candidate_added;
              DROP TRIGGER IF EXISTS graph_candidate_removed;
              DROP TRIGGER IF EXISTS graph_library_added;
              DROP TRIGGER IF EXISTS graph_library_removed;
              DELETE FROM graph_candidates;
              ${schema === "4" ? "DELETE FROM graph_library_targets WHERE role='candidate';" : ""}
              UPDATE graph_links SET resolution='unresolved' WHERE resolution='ambiguous';
              UPDATE graph_meta SET value='${GRAPH_SCHEMA}' WHERE key='schema';`);
      db.exec(libraryTables);
    });
  db.exec(graphTables);
  // The per-file rollup (store-rollup.ts). A store that gets it now has
  // every file to roll up once, at the end of its next index run.
  const rollupNew = !db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='graph_rollup_dirty'",
    )
    .get();
  if (rollupNew)
    migrate(() => {
      db.exec(rollupTables);
      db.exec(markRollup);
    });
  migrate(() => installNotes(db));
  // Path-only markers from early W2-M builds have unknown provenance. Adding
  // nullable columns makes them cache misses until a successful parse stamps them.
  const markerColumns = new Set(
    db
      .prepare("PRAGMA table_info(graph_parse_failures)")
      .all()
      .map((row) => row.name),
  );
  if (["hash", "module", "version"].some((name) => !markerColumns.has(name)))
    migrate(() => {
      for (const name of ["hash", "module", "version"])
        if (!markerColumns.has(name))
          db.exec(`ALTER TABLE graph_parse_failures ADD COLUMN ${name} TEXT`);
    });
  installInvalidationTriggers(db);
  // Those of a first index an older build took over and finished without them.
  migrate(() => {
    db.exec(dropFirstRunIndexes);
    restoreTriggers(db);
  });
  db.prepare("INSERT OR IGNORE INTO graph_meta VALUES ('project',?)").run(
    projectId ?? randomUUID(),
  );
}

/** Whether a writable open would find nothing to create or migrate. */
export function schemaCurrent(db: DatabaseSync): boolean {
  try {
    const schema = graphSchema(db);
    const names = new Set(
      db
        .prepare("SELECT name FROM sqlite_master")
        .all()
        .map((row) => row.name),
    );
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(graph_parse_failures)")
        .all()
        .map((row) => row.name),
    );
    // A run's mark stands while its deferred indexes and triggers are
    // missing: the run (or the next, taking it over) restores them first.
    const marked = !!db
      .prepare("SELECT 1 FROM graph_meta WHERE key='index-run'")
      .get();
    return (
      schema === GRAPH_SCHEMA &&
      graphObjects.every(
        (name) =>
          names.has(name) || (marked && allDeferredIndexes.includes(name)),
      ) &&
      names.has("graph_rollup_dirty") &&
      (marked ||
        (deferredTriggers.every(({ name }) => names.has(name)) &&
          !firstRunIndexes.some((name) => names.has(name)))) &&
      names.has("graph_notes_changed") &&
      names.has("graph_note_rows") &&
      ["hash", "module", "version"].every((name) => columns.has(name))
    );
  } catch {
    return false;
  }
}

function installInvalidationTriggers(db: DatabaseSync): void {
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name='graph_index_dirty_graph_files_INSERT' AND type='trigger'",
      )
      .get()
  )
    return;
  // Upgrade the command-only triggers together. Both receipts belong to
  // the graph itself, so writes through another connection invalidate them too.
  const ddl = invalidationTriggers.map(
    (sql) =>
      `DROP TRIGGER IF EXISTS ${/graph_index_dirty_\w+/.exec(sql)![0].replace("index", "command")};
          ${sql}`,
  );
  beginImmediate(db, `\n${ddl.join("\n")}\nCOMMIT;`);
}
