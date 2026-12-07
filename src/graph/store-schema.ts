// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { beginImmediate } from "../storage/write-lock.js";
import { count } from "./work.js";
import { rollupTables } from "./store-rollup.js";
import { fillNotes, hasNotes, noteTables } from "./store-notes.js";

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
 * A changed target sets the link's resolution. A writer that sets both in
 * one statement (`targetUpdate`) leaves nothing to do: the row is not
 * written a second time.
 */
const targetTrigger = `CREATE TRIGGER IF NOT EXISTS graph_target_changed AFTER UPDATE OF target ON graph_links
  WHEN OLD.target IS NOT NEW.target AND NEW.resolution IS NOT ${resolutionOf("NEW.id", "NEW.target")} BEGIN
    UPDATE graph_links SET resolution=${resolutionOf("NEW.id", "NEW.target")} WHERE id=NEW.id;
  END;`;
/** The trigger's mark of a writer that sets the resolution with the target. */
const TARGET_TRIGGER_MARK = "NEW.resolution IS NOT";
/**
 * Sets a link's target (?1) by id (?2), with the resolution the target
 * trigger would give when the target changes, in the same row write.
 */
export const targetUpdate = `UPDATE graph_links SET target=?1,
  resolution=CASE WHEN target IS ?1 THEN resolution ELSE ${resolutionOf("graph_links.id", "?1")} END
  WHERE id=?2`;
/** Whether the target trigger is the one that skips a resolution already set. */
function targetTriggerCurrent(db: DatabaseSync): boolean {
  const row = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='graph_target_changed'",
    )
    .get();
  return String(row?.sql ?? "").includes(TARGET_TRIGGER_MARK);
}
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
  ${targetTrigger}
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

/** Every table, index and trigger a writable connection creates when missing. */
const graphTables = `CREATE TABLE IF NOT EXISTS graph_files(path TEXT PRIMARY KEY,body TEXT NOT NULL,status TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_parse_failures(path TEXT PRIMARY KEY REFERENCES graph_files(path) ON DELETE CASCADE,hash TEXT,module TEXT,version TEXT);
  CREATE TABLE IF NOT EXISTS graph_contexts(path TEXT PRIMARY KEY,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_symbols(id TEXT PRIMARY KEY,file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,name TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS graph_links(id TEXT PRIMARY KEY,file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,source TEXT REFERENCES graph_symbols(id) ON DELETE CASCADE,target TEXT REFERENCES graph_symbols(id) ON DELETE SET NULL,kind TEXT NOT NULL,body TEXT NOT NULL,module TEXT NOT NULL,origin TEXT NOT NULL,resolution TEXT NOT NULL);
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
  CREATE INDEX IF NOT EXISTS graph_file_summary ON graph_files(path,status,json_extract(body,'$.module'),json_extract(body,'$.hash'),json_extract(body,'$.version'),json_extract(body,'$.result.failureKind'),json_extract(body,'$.result.diagnostics[0]'));`;
const graphObjects = [
  ...graphTables.matchAll(
    /CREATE (?:TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/g,
  ),
].map((match) => match[1]!);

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
    // C-62: a statement on graph_meta alone changes no graph rows.
    const meta =
      /\bgraph_meta\b/.test(sql) && !/\bgraph_(?!meta\b)\w+/.test(sql);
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
export const readableSchema = (schema: unknown): boolean =>
  schema === GRAPH_SCHEMA || schema === "5";
/** The schema version a graph records, if it records one. */
export const graphSchema = (db: DatabaseSync): unknown =>
  db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value;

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
  // A store from an earlier build has the target trigger that always writes
  // the resolution again; this one skips a resolution already set.
  if (!targetTriggerCurrent(db))
    migrate(() => {
      db.exec("DROP TRIGGER IF EXISTS graph_target_changed");
      db.exec(targetTrigger);
    });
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
      db.exec(
        "INSERT OR IGNORE INTO graph_rollup_dirty SELECT path FROM graph_files",
      );
    });
  // The notes index (store-notes.ts): a store that gets it now indexes the
  // notes it already has.
  if (!hasNotes(db))
    migrate(() => {
      db.exec(noteTables);
      db.exec(fillNotes);
    });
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
    return (
      schema === GRAPH_SCHEMA &&
      graphObjects.every((name) => names.has(name)) &&
      names.has("graph_index_dirty_graph_files_INSERT") &&
      names.has("graph_rollup_member_removed") &&
      names.has("graph_notes_changed") &&
      targetTriggerCurrent(db) &&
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
  const ddl = [];
  for (const table of [
    "graph_files",
    "graph_contexts",
    "graph_symbols",
    "graph_links",
    "graph_candidates",
    "graph_library_targets",
    "graph_parse_failures",
  ])
    for (const event of ["INSERT", "UPDATE", "DELETE"])
      ddl.push(`DROP TRIGGER IF EXISTS graph_command_dirty_${table}_${event};
          CREATE TRIGGER IF NOT EXISTS graph_index_dirty_${table}_${event}
          AFTER ${event} ON ${table}
          WHEN EXISTS(SELECT 1 FROM graph_meta WHERE key='command-complete')
            OR EXISTS(SELECT 1 FROM graph_meta WHERE key='analysis-complete') BEGIN
            DELETE FROM graph_meta WHERE key IN ('command-complete','analysis-complete'); END;`);
  beginImmediate(db, `\n${ddl.join("\n")}\nCOMMIT;`);
}
