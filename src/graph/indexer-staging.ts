// SPDX-License-Identifier: MIT
/**
 * A run's parsed records, staged until they are written. The parse phase
 * stages each file's record as it is parsed; the parse write takes the
 * records of modules that do not analyse, and each analysing module's
 * records wait for its analysis (C-53). So no phase holds every parsed
 * file in memory. A module that emits its analysis results one file at a
 * time has them staged too (graph_results), until they are validated and
 * written, and so does a resolver that emits its decisions grouped by the
 * file of the links they decide (graph_decisions).
 *
 * Records and results are held as the objects they are while their size is
 * within a limit: the thread that made them then hands them on, and nothing
 * encodes, copies or decodes them on the way. What comes after the limit is
 * staged as JSON text, so memory does not grow with the project.
 *
 * The stage is a private temporary SQLite database of its own connection:
 * SQLite keeps it in its temporary directory and removes it when it is
 * closed or the process ends. It is not part of the graph store, so it
 * takes no part in the store's transactions, run claims or row counts.
 */
import { DatabaseSync } from "node:sqlite";
import { getHeapStatistics } from "node:v8";
import { guard } from "./kept-input.js";
import { jsonSize } from "./stored-size.js";
import type {
  AddedLink,
  AnalyzedFile,
  GraphFile,
  HeldLinks,
  LinkDraft,
  LinkResolution,
  SourceSize,
} from "./types.js";
import { count } from "./work.js";

/**
 * Records and results are held as objects up to this many bytes in all: a
 * sixteenth of the heap this thread runs in, so about 512 MiB, or less on a
 * machine with less memory or where NODE_OPTIONS sets a smaller heap. That
 * holds a project with 230,000 links whole.
 */
const heldBytesLimit = () => getHeapStatistics().heap_size_limit / 16;

/** One table's rows held as objects, by row id: their `body` is null. */
type HeldRows<T> = Map<number, { value: T; bytes: number }>;
export interface ParseStaging {
  readonly db: DatabaseSync;
  readonly pending: HeldRows<GraphFile>;
  readonly results: HeldRows<AnalyzedFile>;
  readonly links: HeldRows<readonly LinkDraft[]>;
  readonly limitBytes: number;
  /** The size of every object held now (`jsonSize`). */
  heldBytes: number;
}

/** A staged row: its text, or null when the object itself is held. */
type StagedRow = { row: number; body: string | null };

export function openStaging(limitBytes = heldBytesLimit()): ParseStaging {
  const db = new DatabaseSync("");
  // Nothing here outlives the run: no rollback journal, no sync.
  db.exec("PRAGMA journal_mode=OFF");
  db.exec("PRAGMA synchronous=OFF");
  db.exec(
    "CREATE TABLE graph_pending(path TEXT PRIMARY KEY,module TEXT NOT NULL,characters INTEGER NOT NULL,body TEXT)",
  );
  db.exec("CREATE INDEX graph_pending_module ON graph_pending(module)");
  db.exec(
    "CREATE TABLE graph_results(module TEXT NOT NULL,path TEXT NOT NULL,body TEXT)",
  );
  db.exec("CREATE INDEX graph_results_module ON graph_results(module)");
  db.exec(
    "CREATE TABLE graph_decisions(module TEXT NOT NULL,file TEXT NOT NULL,resolutions INTEGER NOT NULL,links INTEGER NOT NULL,body TEXT NOT NULL)",
  );
  db.exec("CREATE TABLE graph_links(file INTEGER PRIMARY KEY,body TEXT)");
  db.exec("CREATE INDEX graph_decisions_file ON graph_decisions(module,file)");
  return {
    db,
    pending: new Map(),
    results: new Map(),
    links: new Map(),
    limitBytes,
    heldBytes: 0,
  };
}

/**
 * Stages `value` through `insert`, which is given its text, or null when the
 * object is held as it is: when it fits, and its text would say the same
 * (`jsonSize`). A held object is shared with whoever made it and whoever
 * reads it, so none may change it (the test suite freezes it).
 */
function hold<T extends object>(
  staging: ParseStaging,
  held: HeldRows<T>,
  value: T,
  insert: (body: string | null) => number | bigint,
): void {
  const bytes = jsonSize(value);
  if (staging.heldBytes + bytes > staging.limitBytes) {
    count("index.stagedAsText");
    insert(JSON.stringify(value));
    return;
  }
  held.set(Number(insert(null)), { value: guard(value), bytes });
  staging.heldBytes += bytes;
}

/** A staged row's value: the held object, or its text decoded afresh. */
const staged = <T>(held: HeldRows<T>, { row, body }: StagedRow): T =>
  body === null ? held.get(row)!.value : (JSON.parse(body) as T);

/** Lets the objects of deleted rows go. */
function release(
  staging: ParseStaging,
  held: HeldRows<object>,
  rows: readonly Record<string, unknown>[],
): void {
  for (const { row } of rows) {
    staging.heldBytes -= held.get(row as number)?.bytes ?? 0;
    held.delete(row as number);
  }
}

export function closeStaging(staging: ParseStaging): void {
  staging.db.close();
}

/** Stages a parsed record; each path is staged once. */
export function holdParsed(staging: ParseStaging, file: GraphFile): void {
  const insert = staging.db.prepare(
    "INSERT INTO graph_pending VALUES (?,?,?,?)",
  );
  hold(
    staging,
    staging.pending,
    file,
    (body) =>
      insert.run(file.path, file.module, file.text.length, body)
        .lastInsertRowid,
  );
}

/** The staged paths, in staging order. */
export function heldPaths(staging: ParseStaging): string[] {
  return staging.db
    .prepare("SELECT path FROM graph_pending ORDER BY rowid")
    .all()
    .map((row) => row.path as string);
}

/**
 * The staged records, in staging order: one module's, or (`except`) those
 * of every other module. Each staged as text is decoded as it is read.
 */
export function* heldRecords(
  staging: ParseStaging,
  modules: { only: string } | { except: ReadonlySet<string> },
): Generator<GraphFile> {
  const rows =
    "only" in modules
      ? staging.db
          .prepare(
            "SELECT rowid AS row,body FROM graph_pending WHERE module=? ORDER BY rowid",
          )
          .iterate(modules.only)
      : staging.db
          .prepare(
            "SELECT rowid AS row,body FROM graph_pending WHERE module NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid",
          )
          .iterate(JSON.stringify([...modules.except]));
  for (const row of rows) yield staged(staging.pending, row as StagedRow);
}

/** One module's staged paths, in staging order. */
export function heldModulePaths(
  staging: ParseStaging,
  module: string,
): string[] {
  return staging.db
    .prepare("SELECT path FROM graph_pending WHERE module=? ORDER BY rowid")
    .all(module)
    .map((row) => row.path as string);
}

/** One module's staged files and the length of their texts, none read. */
export function heldModuleSize(
  staging: ParseStaging,
  module: string,
): SourceSize {
  const { files, characters } = staging.db
    .prepare(
      "SELECT count(*) AS files,total(characters) AS characters FROM graph_pending WHERE module=?",
    )
    .get(module)!;
  return { files: files as number, characters: characters as number };
}

/** Whether every one of `module`'s staged records is held as an object. */
export function heldAsObjects(staging: ParseStaging, module: string): boolean {
  return !staging.db
    .prepare(
      "SELECT 1 FROM graph_pending WHERE module=? AND body IS NOT NULL LIMIT 1",
    )
    .get(module);
}

/** The staged records at these paths, in staging order. */
export function heldRecordsAt(
  staging: ParseStaging,
  paths: readonly string[],
): GraphFile[] {
  if (!paths.length) return [];
  return staging.db
    .prepare(
      "SELECT rowid AS row,body FROM graph_pending WHERE path IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    )
    .all(JSON.stringify(paths))
    .map((row) => staged(staging.pending, row as StagedRow));
}

/** The staged record at `path`. */
export function heldRecord(
  staging: ParseStaging,
  path: string,
): GraphFile | undefined {
  const row = staging.db
    .prepare("SELECT rowid AS row,body FROM graph_pending WHERE path=?")
    .get(path);
  return row ? staged(staging.pending, row as StagedRow) : undefined;
}

/** Whether any record is staged. */
export function holdsAny(staging: ParseStaging): boolean {
  return !!staging.db.prepare("SELECT 1 FROM graph_pending LIMIT 1").get();
}

/** Releases the records of one module, or of every module but these. */
export function releaseHeld(
  staging: ParseStaging,
  modules: { only: string } | { except: ReadonlySet<string> },
): void {
  release(
    staging,
    staging.pending,
    "only" in modules
      ? staging.db
          .prepare(
            "DELETE FROM graph_pending WHERE module=? RETURNING rowid AS row",
          )
          .all(modules.only)
      : staging.db
          .prepare(
            "DELETE FROM graph_pending WHERE module NOT IN (SELECT value FROM json_each(?)) RETURNING rowid AS row",
          )
          .all(JSON.stringify([...modules.except])),
  );
}

/** Releases the records at these paths. */
export function releaseHeldAt(
  staging: ParseStaging,
  paths: readonly string[],
): void {
  release(
    staging,
    staging.pending,
    staging.db
      .prepare(
        "DELETE FROM graph_pending WHERE path IN (SELECT value FROM json_each(?)) RETURNING rowid AS row",
      )
      .all(JSON.stringify(paths)),
  );
}

/** Stages one file `module` analysed. Modules may analyse at the same time. */
export function stageResult(
  staging: ParseStaging,
  module: string,
  file: AnalyzedFile,
): void {
  const insert = staging.db.prepare("INSERT INTO graph_results VALUES (?,?,?)");
  hold(
    staging,
    staging.results,
    file,
    (body) => insert.run(module, file.path, body).lastInsertRowid,
  );
}

/**
 * Rewrites one module's staged results in the order they were staged, a page
 * at a time; only a result `revise` changes (a new object) is written again.
 */
export function reviseStagedResults(
  staging: ParseStaging,
  module: string,
  revise: (file: AnalyzedFile) => AnalyzedFile,
): void {
  const page = staging.db.prepare(
    "SELECT rowid AS row,body FROM graph_results WHERE module=? AND rowid > ? ORDER BY rowid LIMIT 200",
  );
  const update = staging.db.prepare(
    "UPDATE graph_results SET body=? WHERE rowid=?",
  );
  for (let after = 0; ; ) {
    const rows = page.all(module, after) as StagedRow[];
    if (!rows.length) return;
    for (const item of rows) {
      const file = staged(staging.results, item);
      const revised = revise(file);
      if (revised !== file)
        hold(staging, staging.results, revised, (body) => {
          release(staging, staging.results, [item]);
          update.run(body, item.row);
          return item.row;
        });
      after = item.row;
    }
  }
}

/** One module's staged results' paths, in the order they were staged. */
export function stagedResultPaths(
  staging: ParseStaging,
  module: string,
): string[] {
  return staging.db
    .prepare("SELECT path FROM graph_results WHERE module=? ORDER BY rowid")
    .all(module)
    .map((row) => row.path as string);
}

/** One module's staged results in pages of `size`, in staging order; with
 * `taken`, each page is released once the next is asked for. */
export function* stagedResultPages(
  staging: ParseStaging,
  module: string,
  size: number,
  taken = false,
): Generator<AnalyzedFile[]> {
  const page = staging.db.prepare(
    "SELECT rowid AS row,body FROM graph_results WHERE module=? AND rowid > ? ORDER BY rowid LIMIT ?",
  );
  const remove = staging.db.prepare(
    "DELETE FROM graph_results WHERE module=? AND rowid <= ? RETURNING rowid AS row",
  );
  for (let after = 0; ; ) {
    const rows = page.all(module, after, size) as StagedRow[];
    if (!rows.length) return;
    after = rows.at(-1)!.row;
    yield rows.map((row) => staged(staging.results, row));
    if (taken) release(staging, staging.results, remove.all(module, after));
  }
}

/** Releases one module's staged results. */
export function clearResults(staging: ParseStaging, module: string): void {
  release(
    staging,
    staging.results,
    staging.db
      .prepare(
        "DELETE FROM graph_results WHERE module=? RETURNING rowid AS row",
      )
      .all(module),
  );
}

/** Where a first index's analysed links wait for their decisions. */
export function stagedLinks(staging: ParseStaging): HeldLinks {
  const { db, links } = staging;
  const insert = db.prepare("INSERT INTO graph_links VALUES (?,?)");
  const at = db.prepare(
    "SELECT file AS row,body FROM graph_links WHERE file=?",
  );
  const remove = db.prepare(
    "DELETE FROM graph_links WHERE file=? RETURNING file AS row",
  );
  const all = db.prepare("SELECT file FROM graph_links ORDER BY file");
  return {
    put: (file, drafts) =>
      hold(
        staging,
        links,
        drafts,
        (body) => insert.run(file, body).lastInsertRowid,
      ),
    at: (file) => {
      const row = at.get(file);
      return row && staged(links, row as StagedRow);
    },
    release: (file) => release(staging, links, remove.all(file)),
    files: () => all.all().map((row) => row.file as number),
  };
}

/** One file's emitted decisions and added links, as a resolver emitted them. */
export interface FileDecisions {
  resolutions: LinkResolution[];
  links: AddedLink[];
}

/** Stages the decisions a module emitted for links in its `file`. */
export function stageDecisions(
  staging: ParseStaging,
  module: string,
  file: string,
  decisions: FileDecisions,
): void {
  staging.db
    .prepare("INSERT INTO graph_decisions VALUES (?,?,?,?,?)")
    .run(
      module,
      file,
      decisions.resolutions.length,
      decisions.links.length,
      JSON.stringify(decisions),
    );
}

/** A module's staged decisions for links in these files, in the order staged. */
export function stagedDecisionsAt(
  staging: ParseStaging,
  module: string,
  paths: readonly string[],
): FileDecisions {
  const out: FileDecisions = { resolutions: [], links: [] };
  for (const row of staging.db
    .prepare(
      "SELECT body FROM graph_decisions WHERE module=? AND file IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    )
    .iterate(module, JSON.stringify(paths))) {
    const group = JSON.parse(row.body as string) as FileDecisions;
    for (const decision of group.resolutions) out.resolutions.push(decision);
    for (const link of group.links) out.links.push(link);
  }
  return out;
}

/** How many of a module's decisions and added links are staged. */
export function stagedDecisionTotals(
  staging: ParseStaging,
  module: string,
): {
  resolutions: number;
  links: number;
} {
  const row = staging.db
    .prepare(
      "SELECT coalesce(sum(resolutions),0) AS r, coalesce(sum(links),0) AS l FROM graph_decisions WHERE module=?",
    )
    .get(module)!;
  return { resolutions: Number(row.r), links: Number(row.l) };
}

/** A module's staged decisions and added links, in the order staged. */
export function allStagedDecisions(
  staging: ParseStaging,
  module: string,
): FileDecisions {
  const out: FileDecisions = { resolutions: [], links: [] };
  for (const row of staging.db
    .prepare("SELECT body FROM graph_decisions WHERE module=? ORDER BY rowid")
    .iterate(module)) {
    const group = JSON.parse(row.body as string) as FileDecisions;
    for (const decision of group.resolutions) out.resolutions.push(decision);
    for (const link of group.links) out.links.push(link);
  }
  return out;
}

/** Releases a module's staged decisions. */
export function clearDecisions(staging: ParseStaging, module: string): void {
  staging.db.prepare("DELETE FROM graph_decisions WHERE module=?").run(module);
}
