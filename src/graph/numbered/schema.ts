// SPDX-License-Identifier: MIT
// The tables of a graph stored by number (keys.ts). Each fact is stored
// once: a row's file, module and origin follow from its key, its status from
// its file, and only `data` and `facts` are JSON.
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { sqliteFailure } from "../../storage/sqlite-errors.js";
import { STRUCTURE } from "../store-rollup.js";
import { problemStatus } from "../store-schema.js";
import { fileOfKey, firstKey } from "./keys.js";

/** The schema version a graph stored by number records. */
export const NUMBERED_SCHEMA = "7";

/** A link's class, as its row holds it. */
export const linkStates = ["unresolved", "library", "resolved"] as const;
/** The rollup's class for a complete set of several targets. */
const ALL_OF = linkStates.length;

/** `public` is the id's 32 bytes; `identity` is null where it is the name.
 * `place` is the symbol's place in its analysis: an edit moves a symbol, but
 * leaves it the number that links name it by. */
const symbolColumns = `(id INTEGER PRIMARY KEY,public BLOB NOT NULL,name TEXT NOT NULL,identity TEXT,kind INTEGER NOT NULL,start INTEGER NOT NULL,stop INTEGER NOT NULL,ordinal INTEGER NOT NULL,key TEXT NOT NULL,data TEXT,place INTEGER NOT NULL)`;
/** A file's result without its symbols and links: what queries over many
 * files read, then the columns that can be long. `facts` is written as its
 * language hands it over, in text or bytes. */
const resultHead = `id INTEGER PRIMARY KEY,status TEXT NOT NULL,failure TEXT`;
const resultBody = `diagnostics TEXT NOT NULL,facts`;

/** What both stages of a first index share: the files, their text, the words
 * (kinds and modules) that rows hold by number, and the context files and the
 * rows of the completion record as the store in use keeps them. */
const sharedTables = `CREATE TABLE word(id INTEGER PRIMARY KEY,text TEXT NOT NULL UNIQUE);
  CREATE TABLE file(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,module INTEGER NOT NULL,hash TEXT NOT NULL,version TEXT NOT NULL);
  CREATE TABLE source(id INTEGER PRIMARY KEY,text TEXT NOT NULL);
  CREATE TABLE graph_contexts(path TEXT PRIMARY KEY,body TEXT NOT NULL);
  CREATE TABLE graph_command_rows(kind TEXT NOT NULL,path TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(kind,path)) WITHOUT ROWID;`;
/** The parsed files of an index that has not finished: what its analysis
 * reads and what answers meanwhile. */
const parsedTables = `CREATE TABLE parsed_file(${resultHead},${resultBody},links TEXT NOT NULL);
  CREATE TABLE parsed_symbol${symbolColumns};`;
const factKeys = `(key TEXT NOT NULL,file INTEGER NOT NULL,PRIMARY KEY(key,file)) WITHOUT ROWID`;
/** The graph. A parsed link's public id follows from its key, so only an
 * added link stores one. A link's `data` stays as it was analysed; where a
 * decision changed it, `link_data` holds the decided version (null: none).
 * `fact_key` finds the files whose facts say something under a key
 * (`ParseResult.data.keyed`). */
const graphTables = {
  result: `(${resultHead},parse_failed INTEGER NOT NULL,symbols INTEGER NOT NULL,${resultBody})`,
  symbol: symbolColumns,
  link: `(id INTEGER PRIMARY KEY,source INTEGER,target INTEGER,kind INTEGER NOT NULL,state INTEGER NOT NULL,start INTEGER NOT NULL,stop INTEGER NOT NULL,name TEXT NOT NULL,data TEXT,public BLOB)`,
  link_data: `(link INTEGER PRIMARY KEY,data TEXT)`,
  candidate: `(link INTEGER NOT NULL,symbol INTEGER NOT NULL,PRIMARY KEY(link,symbol)) WITHOUT ROWID`,
  library: `(id INTEGER PRIMARY KEY,public BLOB NOT NULL,ecosystem TEXT NOT NULL,unit TEXT NOT NULL,symbol TEXT,version TEXT,version_source TEXT,evidence TEXT NOT NULL)`,
  library_use: `(link INTEGER NOT NULL,library INTEGER NOT NULL,PRIMARY KEY(link,library)) WITHOUT ROWID`,
  fact_key: factKeys,
  file_pair: `(src INTEGER NOT NULL,dst INTEGER,kind INTEGER NOT NULL,state INTEGER NOT NULL,links INTEGER NOT NULL)`,
};

/** The links with their data as decided; `link` has it as analysed. */
const decidedLinks = `CREATE VIEW decided_link AS
  SELECT l.id,l.source,l.target,l.kind,l.state,l.start,l.stop,l.name,
    CASE WHEN d.link IS NULL THEN l.data ELSE d.data END AS data,l.public
  FROM link l LEFT JOIN link_data d ON d.link=l.id;`;

/** The tables of a new store. */
export function createTables(db: DatabaseSync): void {
  db.exec(`${sharedTables}\n${parsedTables}`);
  emptyGraph(db);
  db.exec(`${decidedLinks}\n${factKeysGone}`);
}
/** Starts the graph's rows again, keeping the files and their parses. */
export function emptyGraph(db: DatabaseSync): void {
  for (const [table, columns] of Object.entries(graphTables))
    db.exec(`DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table}${columns};`);
  db.exec("CREATE INDEX library_public ON library(public)");
}

/** Adds the rows of `fact_key` to a graph an older version made, which has
 * none, or what keeps them, inside the caller's transaction. That version opens such a graph
 * still: it analyses every file again (module-version.ts), as this one does
 * after it, so rows that it did not keep are never read. */
export function addFactKeys(db: DatabaseSync, finished: boolean): void {
  db.exec(`CREATE TABLE IF NOT EXISTS fact_key${factKeys};
    DELETE FROM fact_key WHERE file NOT IN (SELECT id FROM file);
    ${factKeysGone}
    ${finished ? factKeyIndex : ""}`);
}

/** Finds a symbol by its public id: the first 8 bytes tell nearly all apart. */
const publicIndex = (table: string) =>
  `CREATE INDEX IF NOT EXISTS ${table}_public ON ${table}(substr(public,1,8));`;
export const byPublicId = "substr(public,1,8)=substr(?1,1,8) AND public=?1";

/** The indexes that answer from the parsed files. */
export function indexParsed(db: DatabaseSync): void {
  db.exec(`${publicIndex("parsed_symbol")}
    CREATE INDEX IF NOT EXISTS parsed_symbol_name ON parsed_symbol(name);`);
}
/** The index that decisions find their targets through. */
export function indexSymbolIds(db: DatabaseSync): void {
  db.exec(publicIndex("symbol"));
}
/** The graph's other indexes, each built once from the finished rows. SQLite
 * counts open and library links from `link_state` only in a query that says
 * `state<2` too. */
/** With a file go its keys, also where a version that does not know them
 * removes it. */
const factKeysGone = `CREATE TRIGGER IF NOT EXISTS fact_key_gone
  AFTER DELETE ON file BEGIN DELETE FROM fact_key WHERE file=old.id; END;`;
const factKeyIndex =
  "CREATE INDEX IF NOT EXISTS fact_key_file ON fact_key(file);";
const finishedIndexes = `CREATE INDEX symbol_name ON symbol(name,kind);
  CREATE INDEX symbol_identity ON symbol(identity) WHERE identity IS NOT NULL;
  CREATE INDEX symbol_kind ON symbol(kind);
  CREATE INDEX link_source ON link(source,kind);
  CREATE INDEX link_target ON link(target,kind) WHERE target IS NOT NULL;
  CREATE INDEX link_state ON link(state,kind) WHERE state<2;
  CREATE INDEX candidate_symbol ON candidate(symbol);
  CREATE INDEX library_unit ON library(unit,symbol);
  CREATE INDEX library_use_library ON library_use(library);
  CREATE INDEX result_problem ON result(status) WHERE ${problemStatus};
  ${factKeyIndex}
  CREATE INDEX file_pair_dst ON file_pair(dst);`;

/** The links from each file to each other, by kind and class (what
 * store-rollup.ts keeps for the graph it describes), of the links and set
 * members selected. */
const pairsOf = (links: string, members: string) => `
  SELECT ${fileOfKey("l.id")} AS src,${fileOfKey("l.target")} AS dst,l.kind,CASE WHEN l.target IS NULL AND l.state=2 THEN 1 ELSE l.state END AS state,count(*) AS links
    FROM link l CROSS JOIN word w ON w.id=l.kind
    WHERE ${links} AND w.text<>'${STRUCTURE}' AND NOT (l.target IS NULL AND l.state=2 AND EXISTS(SELECT 1 FROM candidate WHERE link=l.id))
    GROUP BY 1,2,3,4
  UNION ALL SELECT ${fileOfKey("c.link")},${fileOfKey("c.symbol")},l.kind,${ALL_OF},count(DISTINCT c.link)
    FROM candidate c CROSS JOIN link l ON l.id=c.link CROSS JOIN word w ON w.id=l.kind
    WHERE ${members} AND w.text<>'${STRUCTURE}' GROUP BY 1,2,3`;
const pairs = `INSERT INTO file_pair ${pairsOf("1", "1")};
  CREATE INDEX file_pair_src ON file_pair(src);`;
const pairsOfFile = pairsOf("l.id>=?1 AND l.id<?2", "c.link>=?1 AND c.link<?2");
/** Makes a file's pairs what its links say, writing only those that differ. */
export function refreshPairs(
  sql: (text: string) => StatementSync,
  file: number,
): void {
  const pair = ({ dst, kind, state, links }: Record<string, unknown>) =>
    [dst, kind, state, links].join();
  const wanted = new Map(
    sql(pairsOfFile)
      .all(firstKey(file), firstKey(file + 1))
      .map((row) => [pair(row), row]),
  );
  for (const row of sql(
    "SELECT rowid AS id,dst,kind,state,links FROM file_pair WHERE src=?",
  ).all(file))
    if (!wanted.delete(pair(row)))
      sql("DELETE FROM file_pair WHERE rowid=?").run(row.id!);
  for (const { dst, kind, state, links } of wanted.values())
    sql("INSERT INTO file_pair VALUES (?,?,?,?,?)").run(
      file,
      dst!,
      kind!,
      state!,
      links!,
    );
}
/** Declarations' notes by any part of their text. The text itself stays in
 * the symbol's data. */
const notes = `CREATE VIRTUAL TABLE note USING fts5(doc,tokenize='trigram',content='',contentless_delete=1);
  INSERT INTO note(rowid,doc) SELECT id,json_extract(data,'$.doc') FROM symbol
    WHERE data LIKE '%"doc":%' AND json_extract(data,'$.doc') IS NOT NULL;`;

/**
 * Turns the written rows into the finished graph, inside the caller's
 * transaction. The parsed files go first, so what is built here takes over
 * their pages.
 */
export function finishTables(db: DatabaseSync): void {
  db.exec("DROP TABLE parsed_file; DROP TABLE parsed_symbol;");
  indexSymbolIds(db);
  db.exec(`${finishedIndexes}\n${pairs}\n${notes}`);
  db.exec("INSERT INTO graph_meta VALUES ('spare-pages','1')");
}
/** What a store is marked with that never held a tool's message as it came
 * (tool-message.ts), or was written anew since. */
export const CLEAN_MARK =
  "INSERT OR REPLACE INTO graph_meta VALUES ('messages-cleaned','1')";
/**
 * Up to 0.9.11 a tool's message was stored as it came, and could name an
 * address with its login. This release's first complete index replaces those
 * rows, but SQLite leaves their bytes in the file: it is written anew, once.
 * It never waits, as `givePagesBack`: the next index does it then.
 */
export function forgetOldMessages(db: DatabaseSync): void {
  const done = "SELECT 1 FROM graph_meta WHERE key='messages-cleaned'";
  if (db.prepare(done).get()) return;
  const wait = Number(db.prepare("PRAGMA busy_timeout").get()!.timeout);
  db.exec("PRAGMA busy_timeout=0");
  try {
    db.exec("VACUUM");
    // What a write-ahead log still holds goes too; it answers `busy` while
    // another connection reads the state before.
    if (Number(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy))
      return;
    db.exec(CLEAN_MARK);
  } catch {
    // Locked, or no room for a second copy: the index stands either way.
  } finally {
    db.exec(`PRAGMA busy_timeout=${wait}`);
  }
}
/**
 * Gives back the pages of the parsed files that the finished graph did not
 * take over, once: a run stopped before this leaves it to the next writer
 * that opens the store. It never waits: while another connection writes, a
 * later writer does it.
 */
export function givePagesBack(db: DatabaseSync): void {
  const due = "SELECT 1 FROM graph_meta WHERE key='spare-pages'";
  if (!db.prepare(due).get()) return;
  const wait = Number(db.prepare("PRAGMA busy_timeout").get()!.timeout);
  db.exec("PRAGMA busy_timeout=0");
  try {
    db.exec(`BEGIN IMMEDIATE; PRAGMA incremental_vacuum;
      DELETE FROM graph_meta WHERE key='spare-pages'; COMMIT;`);
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    if (sqliteFailure(error) !== "locked") throw error;
  } finally {
    db.exec(`PRAGMA busy_timeout=${wait}`);
  }
}
