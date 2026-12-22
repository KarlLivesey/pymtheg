// SPDX-License-Identifier: MIT
// The tables of a graph stored by number (keys.ts). Each fact is stored
// once: a row's file, module and origin follow from its key, its status from
// its file, and only `data` and `facts` are JSON.
import type { DatabaseSync } from "node:sqlite";
import { STRUCTURE } from "../store-rollup.js";
import { fileOfKey } from "./keys.js";

/** The schema version a graph stored by number records. */
export const NUMBERED_SCHEMA = "7";

/** A link's class, as its row holds it. */
export const linkStates = ["unresolved", "library", "resolved"] as const;
/** The rollup's class for a complete set of several targets. */
const ALL_OF = linkStates.length;

/** `public` is the id's 32 bytes; `identity` is null where it is the name. */
const symbolColumns = `(id INTEGER PRIMARY KEY,public BLOB NOT NULL,name TEXT NOT NULL,identity TEXT,kind INTEGER NOT NULL,start INTEGER NOT NULL,stop INTEGER NOT NULL,ordinal INTEGER NOT NULL,key TEXT NOT NULL,data TEXT)`;
/** A file's result without its symbols and links. `facts` is written as its
 * language hands it over, in text or bytes. */
const resultColumns = `id INTEGER PRIMARY KEY,status TEXT NOT NULL,failure TEXT,diagnostics TEXT NOT NULL,facts`;

/** What both stages of a first index share: the files, their text and the
 * words (kinds and modules) that rows hold by number. */
const sharedTables = `CREATE TABLE word(id INTEGER PRIMARY KEY,text TEXT NOT NULL UNIQUE);
  CREATE TABLE file(id INTEGER PRIMARY KEY,path TEXT NOT NULL UNIQUE,module INTEGER NOT NULL,hash TEXT NOT NULL,version TEXT NOT NULL);
  CREATE TABLE source(id INTEGER PRIMARY KEY,text TEXT NOT NULL);`;
/** The parsed files of an index that has not finished: what its analysis
 * reads and what answers meanwhile. */
const parsedTables = `CREATE TABLE parsed_file(${resultColumns},links TEXT NOT NULL);
  CREATE TABLE parsed_symbol${symbolColumns};`;
/** The graph. A parsed link's public id follows from its key, so only an
 * added link stores one. */
const graphTables = {
  result: `(${resultColumns},parse_failed INTEGER NOT NULL,symbols INTEGER NOT NULL)`,
  symbol: symbolColumns,
  link: `(id INTEGER PRIMARY KEY,source INTEGER,target INTEGER,kind INTEGER NOT NULL,state INTEGER NOT NULL,start INTEGER NOT NULL,stop INTEGER NOT NULL,name TEXT NOT NULL,data TEXT,public BLOB)`,
  candidate: `(link INTEGER NOT NULL,symbol INTEGER NOT NULL,PRIMARY KEY(link,symbol)) WITHOUT ROWID`,
  library: `(id INTEGER PRIMARY KEY,public BLOB NOT NULL,ecosystem TEXT NOT NULL,unit TEXT NOT NULL,symbol TEXT,version TEXT,version_source TEXT,evidence TEXT NOT NULL)`,
  library_use: `(link INTEGER NOT NULL,library INTEGER NOT NULL,PRIMARY KEY(link,library)) WITHOUT ROWID`,
  file_pair: `(src INTEGER NOT NULL,dst INTEGER,kind INTEGER NOT NULL,state INTEGER NOT NULL,links INTEGER NOT NULL)`,
};

/** The tables of a new store. */
export function createTables(db: DatabaseSync): void {
  db.exec(`${sharedTables}\n${parsedTables}`);
  emptyGraph(db);
}
/** Starts the graph's rows again, keeping the files and their parses. */
export function emptyGraph(db: DatabaseSync): void {
  for (const [table, columns] of Object.entries(graphTables))
    db.exec(`DROP TABLE IF EXISTS ${table}; CREATE TABLE ${table}${columns};`);
  db.exec("CREATE INDEX library_public ON library(public)");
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
/** The graph's other indexes, each built once from the finished rows. */
const finishedIndexes = `CREATE INDEX symbol_name ON symbol(name,kind);
  CREATE INDEX symbol_identity ON symbol(identity) WHERE identity IS NOT NULL;
  CREATE INDEX symbol_kind ON symbol(kind);
  CREATE INDEX link_source ON link(source,kind);
  CREATE INDEX link_target ON link(target,kind) WHERE target IS NOT NULL;
  CREATE INDEX link_open ON link(kind) WHERE state=0;
  CREATE INDEX candidate_symbol ON candidate(symbol);
  CREATE INDEX library_unit ON library(unit,symbol);
  CREATE INDEX library_use_library ON library_use(library);
  CREATE INDEX file_pair_dst ON file_pair(dst);`;

/** The links from each file to each other, by kind and class (what
 * store-rollup.ts keeps for the graph it describes). */
const pairs = `INSERT INTO file_pair
    SELECT ${fileOfKey("l.id")},${fileOfKey("l.target")},l.kind,CASE WHEN l.target IS NULL AND l.state=2 THEN 1 ELSE l.state END,count(*)
    FROM link l JOIN word w ON w.id=l.kind
    WHERE w.text<>'${STRUCTURE}' AND NOT (l.target IS NULL AND l.state=2 AND EXISTS(SELECT 1 FROM candidate WHERE link=l.id))
    GROUP BY 1,2,3,4;
  INSERT INTO file_pair
    SELECT ${fileOfKey("c.link")},${fileOfKey("c.symbol")},l.kind,${ALL_OF},count(DISTINCT c.link)
    FROM candidate c JOIN link l ON l.id=c.link JOIN word w ON w.id=l.kind
    WHERE w.text<>'${STRUCTURE}' GROUP BY 1,2,3;
  CREATE INDEX file_pair_src ON file_pair(src);`;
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
}
