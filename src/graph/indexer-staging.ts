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
 * The stage is a private temporary SQLite database of its own connection:
 * SQLite keeps it in its temporary directory and removes it when it is
 * closed or the process ends. It is not part of the graph store, so it
 * takes no part in the store's transactions, run claims or row counts.
 */
import { DatabaseSync } from "node:sqlite";
import type {
  AddedLink,
  AnalyzedFile,
  GraphFile,
  LinkResolution,
  SourceSize,
} from "./types.js";

export interface ParseStaging {
  readonly db: DatabaseSync;
}

export function openStaging(): ParseStaging {
  const db = new DatabaseSync("");
  // Nothing here outlives the run: no rollback journal, no sync.
  db.exec("PRAGMA journal_mode=OFF");
  db.exec("PRAGMA synchronous=OFF");
  db.exec(
    "CREATE TABLE graph_pending(path TEXT PRIMARY KEY,module TEXT NOT NULL,characters INTEGER NOT NULL,body TEXT NOT NULL)",
  );
  db.exec("CREATE INDEX graph_pending_module ON graph_pending(module)");
  db.exec(
    "CREATE TABLE graph_results(module TEXT NOT NULL,path TEXT NOT NULL,body TEXT NOT NULL)",
  );
  db.exec("CREATE INDEX graph_results_module ON graph_results(module)");
  db.exec(
    "CREATE TABLE graph_decisions(file TEXT NOT NULL,resolutions INTEGER NOT NULL,links INTEGER NOT NULL,body TEXT NOT NULL)",
  );
  db.exec("CREATE INDEX graph_decisions_file ON graph_decisions(file)");
  return { db };
}

export function closeStaging(staging: ParseStaging): void {
  staging.db.close();
}

/** Stages a parsed record; each path is staged once. */
export function holdParsed(staging: ParseStaging, file: GraphFile): void {
  staging.db
    .prepare("INSERT INTO graph_pending VALUES (?,?,?,?)")
    .run(file.path, file.module, file.text.length, JSON.stringify(file));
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
 * of every other module. Each is decoded as it is read.
 */
export function* heldRecords(
  staging: ParseStaging,
  modules: { only: string } | { except: ReadonlySet<string> },
): Generator<GraphFile> {
  const rows =
    "only" in modules
      ? staging.db
          .prepare(
            "SELECT body FROM graph_pending WHERE module=? ORDER BY rowid",
          )
          .iterate(modules.only)
      : staging.db
          .prepare(
            "SELECT body FROM graph_pending WHERE module NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid",
          )
          .iterate(JSON.stringify([...modules.except]));
  for (const row of rows) yield JSON.parse(row.body as string) as GraphFile;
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

/** The staged records at these paths, decoded afresh, in staging order. */
export function heldRecordsAt(
  staging: ParseStaging,
  paths: readonly string[],
): GraphFile[] {
  if (!paths.length) return [];
  return staging.db
    .prepare(
      "SELECT body FROM graph_pending WHERE path IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    )
    .all(JSON.stringify(paths))
    .map((row) => JSON.parse(row.body as string) as GraphFile);
}

/** The staged record at `path`, decoded afresh. */
export function heldRecord(
  staging: ParseStaging,
  path: string,
): GraphFile | undefined {
  const row = staging.db
    .prepare("SELECT body FROM graph_pending WHERE path=?")
    .get(path);
  return row ? (JSON.parse(row.body as string) as GraphFile) : undefined;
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
  if ("only" in modules)
    staging.db
      .prepare("DELETE FROM graph_pending WHERE module=?")
      .run(modules.only);
  else
    staging.db
      .prepare(
        "DELETE FROM graph_pending WHERE module NOT IN (SELECT value FROM json_each(?))",
      )
      .run(JSON.stringify([...modules.except]));
}

/** Stages one file `module` analysed. Modules may analyse at the same time. */
export function stageResult(
  staging: ParseStaging,
  module: string,
  file: AnalyzedFile,
): void {
  staging.db
    .prepare("INSERT INTO graph_results VALUES (?,?,?)")
    .run(module, file.path, JSON.stringify(file));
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
    "SELECT rowid AS row, body FROM graph_results WHERE module=? AND rowid > ? ORDER BY rowid LIMIT 200",
  );
  const update = staging.db.prepare(
    "UPDATE graph_results SET body=? WHERE rowid=?",
  );
  for (let after = 0; ; ) {
    const rows = page.all(module, after) as { row: number; body: string }[];
    if (!rows.length) return;
    for (const { row, body } of rows) {
      const file = JSON.parse(body) as AnalyzedFile;
      const revised = revise(file);
      if (revised !== file) update.run(JSON.stringify(revised), row);
      after = row;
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

/** One module's staged results in pages of `size`, in staging order. */
export function* stagedResultPages(
  staging: ParseStaging,
  module: string,
  size: number,
): Generator<AnalyzedFile[]> {
  let page: AnalyzedFile[] = [];
  for (const row of staging.db
    .prepare("SELECT body FROM graph_results WHERE module=? ORDER BY rowid")
    .iterate(module)) {
    page.push(JSON.parse(row.body as string) as AnalyzedFile);
    if (page.length === size) {
      yield page;
      page = [];
    }
  }
  if (page.length) yield page;
}

/** Releases one module's staged results. */
export function clearResults(staging: ParseStaging, module: string): void {
  staging.db.prepare("DELETE FROM graph_results WHERE module=?").run(module);
}

/** One file's emitted decisions and added links, as a resolver emitted them. */
export interface FileDecisions {
  resolutions: LinkResolution[];
  links: AddedLink[];
}

/** Stages the decisions a resolver emitted for links in `file`. */
export function stageDecisions(
  staging: ParseStaging,
  file: string,
  decisions: FileDecisions,
): void {
  staging.db
    .prepare("INSERT INTO graph_decisions VALUES (?,?,?,?)")
    .run(
      file,
      decisions.resolutions.length,
      decisions.links.length,
      JSON.stringify(decisions),
    );
}

/** The staged decisions for links in these files, in the order staged. */
export function stagedDecisionsAt(
  staging: ParseStaging,
  paths: readonly string[],
): FileDecisions {
  const out: FileDecisions = { resolutions: [], links: [] };
  for (const row of staging.db
    .prepare(
      "SELECT body FROM graph_decisions WHERE file IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    )
    .iterate(JSON.stringify(paths))) {
    const group = JSON.parse(row.body as string) as FileDecisions;
    for (const decision of group.resolutions) out.resolutions.push(decision);
    for (const link of group.links) out.links.push(link);
  }
  return out;
}

/** How many decisions and added links are staged, over every file. */
export function stagedDecisionTotals(staging: ParseStaging): {
  resolutions: number;
  links: number;
} {
  const row = staging.db
    .prepare(
      "SELECT coalesce(sum(resolutions),0) AS r, coalesce(sum(links),0) AS l FROM graph_decisions",
    )
    .get()!;
  return { resolutions: Number(row.r), links: Number(row.l) };
}

/** Every staged decision and added link, in the order staged. */
export function allStagedDecisions(staging: ParseStaging): FileDecisions {
  const out: FileDecisions = { resolutions: [], links: [] };
  for (const row of staging.db
    .prepare("SELECT body FROM graph_decisions ORDER BY rowid")
    .iterate()) {
    const group = JSON.parse(row.body as string) as FileDecisions;
    for (const decision of group.resolutions) out.resolutions.push(decision);
    for (const link of group.links) out.links.push(link);
  }
  return out;
}

/** Releases every staged decision. */
export function clearDecisions(staging: ParseStaging): void {
  staging.db.exec("DELETE FROM graph_decisions");
}
