// SPDX-License-Identifier: MIT
// The graph's per-file rollup: each file's declaration count, and the links
// from each file to each other file counted by kind and class. Studio's code
// graph reads its folder levels from it. Triggers note which files' rows
// changed (a link, a set member or a declaration written, rewritten or
// removed, by parse or analysis alike); a completed index run recomputes the
// rollup for those files only, so a one-file edit updates one file's rows.
import type { DatabaseSync } from "node:sqlite";

/** `contains` records nesting; the rollup counts dependencies. */
export const STRUCTURE = "contains";

/** The rollup's own tables (also built by Studio for a store without them). */
export const rollupData = `CREATE TABLE IF NOT EXISTS graph_rollup_files(path TEXT PRIMARY KEY,symbols INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS graph_rollup_pairs(src TEXT NOT NULL,dst TEXT,kind TEXT NOT NULL,class TEXT NOT NULL,n INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS graph_rollup_pairs_src ON graph_rollup_pairs(src);
  CREATE INDEX IF NOT EXISTS graph_rollup_pairs_dst ON graph_rollup_pairs(dst);`;
/**
 * A trigger's statements take the conflict policy of the statement that
 * fired it, so they insert only what is absent rather than rely on OR IGNORE.
 */
const triggers = `CREATE TRIGGER IF NOT EXISTS graph_rollup_file_added AFTER INSERT ON graph_files BEGIN
    INSERT INTO graph_rollup_dirty SELECT NEW.path WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=NEW.path); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_file_removed AFTER DELETE ON graph_files BEGIN
    INSERT INTO graph_rollup_dirty SELECT OLD.path WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=OLD.path); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_symbol_added AFTER INSERT ON graph_symbols BEGIN
    INSERT INTO graph_rollup_dirty SELECT NEW.file WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=NEW.file); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_symbol_removed AFTER DELETE ON graph_symbols BEGIN
    INSERT INTO graph_rollup_dirty SELECT OLD.file WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=OLD.file); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_link_added AFTER INSERT ON graph_links BEGIN
    INSERT INTO graph_rollup_dirty SELECT NEW.file WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=NEW.file); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_link_removed AFTER DELETE ON graph_links BEGIN
    INSERT INTO graph_rollup_dirty SELECT OLD.file WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=OLD.file); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_link_changed AFTER UPDATE ON graph_links BEGIN
    INSERT INTO graph_rollup_dirty SELECT NEW.file WHERE NOT EXISTS (SELECT 1 FROM graph_rollup_dirty WHERE path=NEW.file); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_member_added AFTER INSERT ON graph_candidates BEGIN
    INSERT INTO graph_rollup_dirty SELECT l.file FROM graph_links l WHERE l.id=NEW.link AND NOT EXISTS (SELECT 1 FROM graph_rollup_dirty d WHERE d.path=l.file); END;
  CREATE TRIGGER IF NOT EXISTS graph_rollup_member_removed AFTER DELETE ON graph_candidates BEGIN
    INSERT INTO graph_rollup_dirty SELECT l.file FROM graph_links l WHERE l.id=OLD.link AND NOT EXISTS (SELECT 1 FROM graph_rollup_dirty d WHERE d.path=l.file); END;`;
/** The triggers that note which files' rows changed, one statement each. */
export const rollupTriggers = triggers.split(/(?<=END;)\s*/).filter(Boolean);
/** The rollup in the graph: its tables, and the files waiting to be rolled up. */
export const rollupTables = `${rollupData}
  CREATE TABLE IF NOT EXISTS graph_rollup_dirty(path TEXT PRIMARY KEY) WITHOUT ROWID;
  ${triggers}`;
/** Notes every stored file as waiting to be rolled up. */
export const markRollup =
  "INSERT OR IGNORE INTO graph_rollup_dirty SELECT path FROM graph_files;";
/** Keeps the rollup not current while no trigger notes files: "" is no path. */
export const unmarkedRollup =
  "INSERT OR IGNORE INTO graph_rollup_dirty VALUES ('');";

/**
 * The statements that recompute the rollup rows of the files `scope` selects
 * (a subquery of paths), reading the graph tables in schema `from` (`""`, or
 * `"g."` for an attached graph) into the connection's own rollup tables.
 */
export function rollupStatements(
  scope: string,
  from = "",
): { files: string[]; pairs: string[] } {
  const g = (table: string) => `${from}${table}`;
  const files = [
    `DELETE FROM graph_rollup_files WHERE path IN (${scope})`,
    `INSERT INTO graph_rollup_files
     SELECT f.path,(SELECT count(*) FROM ${g("graph_symbols")} s WHERE s.file=f.path)
     FROM ${g("graph_files")} f WHERE f.path IN (${scope})`,
  ];
  // Unary + keeps SQLite on the file index: the target and resolution
  // indexes each match a large share of all links.
  const pairs = [
    `DELETE FROM graph_rollup_pairs WHERE src IN (${scope})`,
    // One target: the link's own target.
    `INSERT INTO graph_rollup_pairs SELECT l.file,t.file,l.kind,'resolved',count(*)
     FROM ${g("graph_links")} l JOIN ${g("graph_symbols")} t ON t.id=l.target
     WHERE l.file IN (${scope}) AND l.kind<>'${STRUCTURE}' GROUP BY l.file,t.file,l.kind`,
    // A complete set of several targets: counted once per target file.
    `INSERT INTO graph_rollup_pairs SELECT l.file,t.file,l.kind,'all-of',count(DISTINCT l.id)
     FROM ${g("graph_links")} l JOIN ${g("graph_candidates")} c ON c.link=l.id
     JOIN ${g("graph_symbols")} t ON t.id=c.symbol
     WHERE l.file IN (${scope}) AND +l.target IS NULL AND +l.resolution='resolved'
       AND l.kind<>'${STRUCTURE}'
     GROUP BY l.file,t.file,l.kind`,
    // No target in the project: unknown, or libraries only.
    `INSERT INTO graph_rollup_pairs SELECT l.file,NULL,l.kind,
       CASE WHEN l.resolution='unresolved' THEN 'unresolved' ELSE 'library' END,count(*)
     FROM ${g("graph_links")} l
     WHERE l.file IN (${scope}) AND +l.target IS NULL AND l.kind<>'${STRUCTURE}'
       AND NOT EXISTS (SELECT 1 FROM ${g("graph_candidates")} c WHERE c.link=l.id)
     GROUP BY l.file,l.kind,4`,
  ];
  return { files, pairs };
}

/** Recomputes the rollup of the files changed since it was last current. */
export function refreshRollup(db: DatabaseSync): number {
  const dirty = Number(
    db.prepare("SELECT count(*) AS n FROM graph_rollup_dirty").get()!.n,
  );
  if (!dirty) return 0;
  const { files, pairs } = rollupStatements(
    "SELECT path FROM graph_rollup_dirty",
  );
  for (const statement of [...files, ...pairs]) db.exec(statement);
  db.exec("DELETE FROM graph_rollup_dirty");
  return dirty;
}

/** Whether the store's rollup is current (present, nothing waiting). */
export function rollupCurrent(db: DatabaseSync): boolean {
  try {
    return !db.prepare("SELECT 1 FROM graph_rollup_dirty LIMIT 1").get();
  } catch {
    return false;
  }
}
