// SPDX-License-Identifier: MIT
// C-35: what a cold index spends in the store. Runs one cold index of
// <root> into a new store at <graph.sqlite> (the options `graph index` uses)
// and records, per SQL statement text: calls, wall time (including the
// triggers and index maintenance it causes), rows changed and bytes bound;
// transactions; the indexer's stages and work counts; and, after the run,
// the pages and payload bytes of every table and index (dbstat) and the
// row count of every table. Measurement variants change only the store's
// schema for this run, to price one candidate at a time:
//   --variant no-dirty-triggers   drop the 21 completion-invalidation triggers
//   --variant late-indexes        drop the secondary indexes, build them after
//   --variant temp-memory         the store's connection keeps temporary files
//                                 (statement journals) in memory
// Timings are observations; counts are deterministic.
//   node scripts/store-cost/measure.ts <dist> <root> <graph.sqlite> <out.json> [--variant V]
import "../isolated-home.mjs";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import sqlite from "node:sqlite";

const [dist, root, graph, out, ...flags] = process.argv.slice(2);
if (!out)
  throw Error(
    "usage: measure.ts <dist> <root> <graph.sqlite> <out.json> [--variant V]",
  );
const variantAt = flags.indexOf("--variant");
// Variants combine with "+", for example temp-memory+late-indexes.
const variant = variantAt < 0 ? "production" : flags[variantAt + 1]!;
const parts = new Set(variant.split("+"));
for (const part of parts)
  if (
    ![
      "production",
      "no-dirty-triggers",
      "late-indexes",
      "temp-memory",
    ].includes(part) &&
    !/^batch=[1-9][0-9]*$/.test(part) &&
    !/^checkpoint=[0-9]+$/.test(part) &&
    !/^rows=[1-9][0-9]*$/.test(part)
  )
    throw Error(`unknown variant ${part}`);

/** What one SQL statement text cost over the run. */
type Entry = {
  calls: number;
  wallMs: number;
  changes: number;
  bytes: number;
  prepares: number;
  prepareMs: number;
  temporary?: unknown[] | null;
};
/** A statement method as it is wrapped below. */
type StatementMethod = (this: unknown, ...args: unknown[]) => unknown;
/** The arguments of `prepare` after the SQL text. */
type PrepareRest =
  Parameters<sqlite.DatabaseSync["prepare"]> extends [string, ...infer R]
    ? R
    : never;
const statements = new Map<string, Entry>();
const key = (sql: string) => sql.replace(/\s+/g, " ").trim().slice(0, 160);
const entry = (sql: string) => {
  const k = key(sql);
  let e = statements.get(k);
  if (!e)
    statements.set(
      k,
      (e = {
        calls: 0,
        wallMs: 0,
        changes: 0,
        bytes: 0,
        prepares: 0,
        prepareMs: 0,
      }),
    );
  return e;
};
const bound = (args: unknown[]) => {
  let bytes = 0;
  for (const arg of args)
    if (typeof arg === "string") bytes += Buffer.byteLength(arg);
  return bytes;
};
const proto = sqlite.DatabaseSync.prototype;
// Each original is called with the connection it was called on (.call).
// eslint-disable-next-line @typescript-eslint/unbound-method
const prepare = proto.prepare;
// eslint-disable-next-line @typescript-eslint/unbound-method
const exec = proto.exec;
let inStatement = false;
// batch=N (measurement only): the store's write transactions are merged,
// N to one commit, by holding the transaction open across N of them. It
// prices fewer, larger transactions; it does not keep the run's crash rules.
const batch = Number(
  [...parts].find((part) => part.startsWith("batch="))?.slice(6) ?? 1,
);
// checkpoint=N (measurement only): the write-ahead log checkpoints every N
// pages instead of the store's interval; 0 leaves the whole log to the
// checkpoint on close.
const checkpoint = [...parts]
  .find((part) => part.startsWith("checkpoint="))
  ?.slice(11);
let held = 0;
// C-37: wall-clock time of every write commit, to count the batches a
// waiter's wait spans, and the largest size the log reached.
const commitTimes: number[] = [];
let maxWalBytes = 0;
// The write lock's longest hold: BEGIN IMMEDIATE to COMMIT or ROLLBACK.
let lockedAt: number | undefined;
let longestHoldMs = 0;
let holds = 0;
// Holds over a second, with the first writing statement and the count of
// statements in them, to say what held the lock.
const longHolds: {
  ms: number;
  first: string | undefined;
  statements: number;
}[] = [];
let holdFirst: string | undefined;
let holdStatements = 0;
let heldDeferred = 0;
proto.exec = function (this: sqlite.DatabaseSync, sql: string) {
  // The store's own connection only: not the turnstile beside it (C-37).
  const store_ = !String(this.location?.() ?? "").endsWith("-turnstile");
  if (store_ && sql === "COMMIT" && lockedAt !== undefined) {
    commitTimes.push(Date.now());
    try {
      maxWalBytes = Math.max(maxWalBytes, statSync(`${graph}-wal`).size);
    } catch {
      // No log (rollback journal).
    }
  }
  if (!store_) {
    // Not the store's lock.
  } else if (sql === "BEGIN IMMEDIATE") lockedAt = performance.now();
  else if (
    lockedAt !== undefined &&
    (sql === "COMMIT" || sql.startsWith("ROLLBACK;") || sql === "ROLLBACK")
  ) {
    const held = performance.now() - lockedAt;
    longestHoldMs = Math.max(longestHoldMs, held);
    if (held > 1000)
      longHolds.push({
        ms: Math.round(held),
        first: holdFirst,
        statements: holdStatements,
      });
    holds++;
    lockedAt = undefined;
    holdFirst = undefined;
    holdStatements = 0;
  }
  if (checkpoint !== undefined && /wal_autocheckpoint=\d+/.test(sql))
    sql = sql.replace(
      /wal_autocheckpoint=\d+/,
      `wal_autocheckpoint=${checkpoint}`,
    );
  if (parts.has("temp-memory") && sql.includes("PRAGMA foreign_keys=ON"))
    exec.call(this, "PRAGMA temp_store=MEMORY");
  if (batch > 1) {
    const open = this.isTransaction;
    if (sql === "BEGIN IMMEDIATE" && open && held) return;
    if (sql === "BEGIN" && open && held) {
      heldDeferred++;
      return;
    }
    if (sql === "COMMIT" && heldDeferred) {
      heldDeferred--;
      return;
    }
    if (sql === "COMMIT" && ++held < batch) return;
    if (sql === "COMMIT") held = 0;
    if (sql === "ROLLBACK") held = 0;
    if (
      /^PRAGMA (journal_mode|synchronous=FULL|temp_store=MEMORY)/.test(sql) &&
      open &&
      held
    ) {
      if (sql.startsWith("PRAGMA temp_store")) return;
      held = 0;
      exec.call(this, "COMMIT");
    }
  }
  const e = entry(sql);
  const started = performance.now();
  try {
    return exec.call(this, sql);
  } finally {
    e.calls++;
    e.wallMs += performance.now() - started;
  }
};
proto.prepare = function (
  this: sqlite.DatabaseSync,
  sql: string,
  ...rest: PrepareRest
) {
  const e = entry(sql);
  const preparing = performance.now();
  const statement = prepare.call(this, sql, ...rest);
  e.prepares++;
  e.prepareMs += performance.now() - preparing;
  // Whether the plan sorts or deduplicates in a temporary B-tree (which
  // temp_store decides the place of), or uses a temporary index.
  if (
    e.temporary === undefined &&
    /^\s*(SELECT|INSERT|UPDATE|DELETE|WITH)/i.test(sql)
  )
    try {
      e.temporary = prepare
        .call(this, `EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((row) => row.detail as string)
        .filter((detail) => /TEMP|AUTOMATIC/.test(detail));
    } catch {
      e.temporary = null;
    }
  const methods = statement as unknown as Record<
    "run" | "get" | "all" | "iterate",
    StatementMethod
  >;
  for (const method of ["run", "get", "all", "iterate"] as const) {
    const original = methods[method];
    methods[method] = function (this: unknown, ...args: unknown[]) {
      if (inStatement) return original.apply(this, args);
      if (lockedAt !== undefined) {
        holdStatements++;
        if (holdFirst === undefined && !/^(SELECT|PRAGMA)/.test(sql))
          holdFirst = key(sql).slice(0, 80);
      }
      inStatement = true;
      const started = performance.now();
      try {
        const result = original.apply(this, args);
        if (method === "run")
          e.changes += Number((result as { changes: number | bigint }).changes);
        return result;
      } finally {
        inStatement = false;
        e.calls++;
        e.bytes += bound(args);
        e.wallMs += performance.now() - started;
      }
    };
  }
  return statement;
};

type Report = {
  claimed: number;
  failedCount: number;
  symbols: number;
  links: number;
  analysisErrors: unknown[];
  resolutionErrors: unknown[];
};
const load = <T>(path: string) =>
  import(pathToFileURL(resolve(dist!, path)).href) as Promise<T>;
const graphStore = await load<{
  graphStorage: (store: unknown) => unknown;
  close: (store: unknown) => void;
}>("graph/store.js");
const { discoverLanguages, indexProject, openSqliteGraphStore, storeSettings } =
  await load<{
    discoverLanguages: () => Promise<unknown>;
    indexProject: (
      root: string,
      registry: unknown,
      storage: unknown,
      options: { excludeDirectories: string[]; signal: AbortSignal },
    ) => Promise<Report>;
    openSqliteGraphStore: (path: string, projectId: string) => unknown;
    storeSettings: { writeBatchRows: number };
  }>("graph/index.js");
const { graphWork, resetGraphWork } = await load<{
  graphWork: {
    counts: Record<string, number>;
    stages: Record<string, { wallMs: number; cpuMs: number; calls: number }>;
  };
  resetGraphWork: () => void;
}>("graph/work.js");
const registry = await discoverLanguages();
// rows=N: the store's write batch budget instead of its default.
const rows = [...parts].find((part) => part.startsWith("rows="))?.slice(5);
if (rows !== undefined) storeSettings.writeBatchRows = Number(rows);
const store = openSqliteGraphStore(graph!, "c35-measure");
// The schema changes of a variant go through their own connection, before
// the run: the store's connection sees them as another writer's commit.
const side = new sqlite.DatabaseSync(graph!);
const indexes = side
  .prepare(
    "SELECT name,sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name",
  )
  .all() as { name: string; sql: string }[];
if (parts.has("no-dirty-triggers"))
  for (const row of side
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'graph_index_dirty_%'",
    )
    .all() as { name: string }[])
    side.exec(`DROP TRIGGER ${row.name}`);
if (parts.has("late-indexes"))
  for (const row of indexes)
    if (row.name !== "graph_file_status") side.exec(`DROP INDEX ${row.name}`);
side.close();
resetGraphWork();
statements.clear();
const io = () =>
  Object.fromEntries(
    readFileSync("/proc/self/io", "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(": "))
      .map(([name, value]): [string, number] => [name!, Number(value)]),
  );
const ioBefore = io();
const cpu = process.cpuUsage();
const wall = performance.now();
let report: Report;
let lateIndexMs = 0;
let closeMs: number;
try {
  report = await indexProject(root!, registry, graphStore.graphStorage(store), {
    excludeDirectories: [".pymtheg"],
    signal: new AbortController().signal,
  });
} finally {
  const closing = performance.now();
  graphStore.close(store);
  closeMs = performance.now() - closing;
}
if (parts.has("late-indexes")) {
  const db = new sqlite.DatabaseSync(graph!);
  const started = performance.now();
  for (const row of indexes)
    if (row.name !== "graph_file_status") db.exec(row.sql);
  lateIndexMs = performance.now() - started;
  db.close();
}
const used = process.cpuUsage(cpu);
const wallMs = performance.now() - wall;

const db = new sqlite.DatabaseSync(graph!, { readOnly: true, timeout: 30_000 });
const objects = db
  .prepare(
    `SELECT s.name, m.type, m.tbl_name AS tbl, count(*) AS pages,
      sum(s.payload) AS payload, sum(s.unused) AS unused, sum(s.pgsize) AS bytes
    FROM dbstat s LEFT JOIN sqlite_master m ON m.name=s.name
    GROUP BY s.name ORDER BY bytes DESC`,
  )
  .all()
  .map((row) => ({ ...row }));
const tables = Object.fromEntries(
  db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map(({ name }): [string, number] => [
      name as string,
      Number(
        db.prepare(`SELECT count(*) AS n FROM ${name as string}`).get()!.n,
      ),
    ]),
);
// Where the bytes of graph_files.body go: the source text, the parse result
// (symbols, links), and the rest of the record.
const fileBody = db
  .prepare(
    `SELECT sum(length(body)) AS body, sum(length(json_extract(body,'$.text'))) AS text,
      sum(length(json_extract(body,'$.result'))) AS result,
      sum(length(json_extract(body,'$.result.symbols'))) AS symbols,
      sum(length(json_extract(body,'$.result.links'))) AS links
    FROM graph_files`,
  )
  .get();
const pageSize = Number(db.prepare("PRAGMA page_size").get()!.page_size);
const pageCount = Number(db.prepare("PRAGMA page_count").get()!.page_count);
db.close();

writeFileSync(
  out,
  JSON.stringify(
    {
      variant,
      wallMs: Math.round(wallMs),
      cpuMs: Math.round((used.user + used.system) / 1000),
      lateIndexMs: Math.round(lateIndexMs),
      closeMs: Math.round(closeMs),
      writeBatchRows: storeSettings.writeBatchRows,
      longestHoldMs: Math.round(longestHoldMs),
      maxWalBytes,
      commitTimes,
      holds,
      longHolds: longHolds.sort((a, b) => b.ms - a.ms).slice(0, 20),
      maxRssKiB: process.resourceUsage().maxRSS,
      // Bytes this process wrote: write_bytes reached the storage layer
      // (page cache of the disk or memory-backed file system).
      io: Object.fromEntries(
        Object.entries(io()).map(([name, value]) => [
          name,
          value - ioBefore[name]!,
        ]),
      ),
      report: {
        claimed: report.claimed,
        failedCount: report.failedCount,
        symbols: report.symbols,
        links: report.links,
        analysisErrors: report.analysisErrors.length,
        resolutionErrors: report.resolutionErrors.length,
      },
      databaseBytes: pageSize * pageCount,
      fileBody: { ...fileBody },
      objects,
      tables,
      statements: [...statements]
        .map(([sql, e]) => ({
          sql,
          ...e,
          wallMs: Math.round(e.wallMs),
          prepareMs: Math.round(e.prepareMs),
        }))
        .sort((a, b) => b.wallMs - a.wallMs),
      stages: Object.fromEntries(
        Object.entries(graphWork.stages).map(([name, time]) => [
          name,
          {
            wallMs: Math.round(time.wallMs),
            cpuMs: Math.round(time.cpuMs),
            calls: time.calls,
          },
        ]),
      ),
      counts: graphWork.counts,
    },
    null,
    1,
  ),
);
