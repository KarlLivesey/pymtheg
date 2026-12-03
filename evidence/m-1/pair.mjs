// SPDX-License-Identifier: MIT
// Paired graph facts: each pin indexed cold by the base and the head build,
// with the Go toolchain route off and on, each in its own Node process at the
// default heap (index-one.mjs). The two stores of a pin and mode are compared
// row for row in SQLite, every column of the tables scripts/reindex/dump.mjs
// compares (files, contexts, failures, symbols, links, candidates, library
// targets) and the project id. One JSON line per pin and mode, also kept in
// <out>/<pin>/<mode>/result.json so a rerun skips finished pairs.
//   node evidence/m-1/pair.mjs <base dist> <head dist> <pins dir> <out dir> <jobs> <pin>...
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const TABLES = [
  "graph_files",
  "graph_contexts",
  "graph_parse_failures",
  "graph_symbols",
  "graph_links",
  "graph_candidates",
  "graph_library_targets",
];
/** Per table: rows in each store, and rows only in one (every column). */
function compareStores(a, b) {
  const db = new DatabaseSync(a, { readOnly: true });
  try {
    db.exec(`ATTACH DATABASE '${b.replaceAll("'", "''")}' AS other`);
    const rows = {};
    const differences = [];
    for (const table of TABLES) {
      const has = (schema) =>
        !!db
          .prepare(
            `SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`,
          )
          .get(table);
      if (!has("main") && !has("other")) continue;
      const count = (sql) => db.prepare(sql).get().n;
      rows[table] = count(`SELECT count(*) AS n FROM main.${table}`);
      const otherRows = count(`SELECT count(*) AS n FROM other.${table}`);
      const onlyBase = count(
        `SELECT count(*) AS n FROM (SELECT * FROM main.${table} EXCEPT SELECT * FROM other.${table})`,
      );
      const onlyHead = count(
        `SELECT count(*) AS n FROM (SELECT * FROM other.${table} EXCEPT SELECT * FROM main.${table})`,
      );
      if (onlyBase || onlyHead || rows[table] !== otherRows)
        differences.push({
          table,
          base: rows[table],
          head: otherRows,
          onlyBase,
          onlyHead,
          examples: db
            .prepare(
              `SELECT * FROM (SELECT 'base' AS side, * FROM (SELECT * FROM main.${table} EXCEPT SELECT * FROM other.${table}) UNION ALL SELECT 'head', * FROM (SELECT * FROM other.${table} EXCEPT SELECT * FROM main.${table})) LIMIT 6`,
            )
            .all()
            .map((row) => JSON.stringify(row).slice(0, 600)),
        });
    }
    const project = (schema) =>
      db
        .prepare(`SELECT value FROM ${schema}.graph_meta WHERE key='project'`)
        .get()?.value;
    if (project("main") !== project("other"))
      differences.push({ table: "graph_meta", project: [project("main"), project("other")] });
    return { rows, differences };
  } finally {
    db.close();
  }
}

const [baseDist, headDist, pins, out, jobs, ...ids] = process.argv.slice(2);
if (!ids.length)
  throw Error(
    "usage: pair.mjs <base dist> <head dist> <pins dir> <out dir> <jobs> <pin>...",
  );
mkdirSync(out, { recursive: true });
const pinName = (id) => id.replace(/[^A-Za-z0-9._-]/g, "_");

const run = (args) =>
  new Promise((done) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4000)));
    child.on("close", (code, signal) => done({ code, signal, stderr }));
  });

/** Go links, and those the toolchain route decided (C-43 records). */
function goCounts(graph) {
  const db = new DatabaseSync(graph, { readOnly: true });
  try {
    let links = 0;
    let toolchain = 0;
    let resolved = 0;
    for (const row of db.prepare("SELECT target, body FROM graph_links").iterate()) {
      const body = JSON.parse(row.body);
      if (body.module !== "go") continue;
      links++;
      if (row.target) resolved++;
      const data = body.data ?? {};
      if (data.toolchain?.origin === "toolchain" || data.origin === "toolchain")
        toolchain++;
    }
    return { links, resolved, toolchain };
  } finally {
    db.close();
  }
}

async function one(id, mode, build, dist) {
  const dir = join(out, pinName(id), mode, build);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const graph = join(dir, "graph.sqlite");
  const metrics = join(dir, "metrics.json");
  const result = await run([
    "evidence/m-1/index-one.mjs",
    dist,
    join(pins, pinName(id)),
    graph,
    "m1-pair",
    mode,
    dir,
    metrics,
  ]);
  if (result.code !== 0 || !existsSync(metrics))
    return {
      ok: false,
      code: result.code,
      signal: result.signal,
      heap: /heap out of memory|Allocation failed/i.test(result.stderr),
      stderr: result.stderr.slice(-600),
    };
  const m = JSON.parse(readFileSync(metrics, "utf8"));
  return {
    ok: true,
    graph,
    wallMs: m.wallMs,
    errors: m.analysisErrors.length + m.resolutionErrors.length,
    toolchainNotes: m.toolchains
      .filter((item) => item.module === "go")
      .map((item) => item.note),
    go: goCounts(graph),
  };
}

const clean = (id) =>
  execFileSync("git", ["status", "--porcelain", "--ignored"], {
    cwd: join(pins, pinName(id)),
    encoding: "utf8",
  }).trim() === "";

const queue = ids.flatMap((id) =>
  ["source", "toolchain"].map((mode) => ({ id, mode })),
);
async function worker() {
  for (let item = queue.shift(); item; item = queue.shift()) {
    const { id, mode } = item;
    const saved = join(out, pinName(id), mode, "result.json");
    if (existsSync(saved)) {
      console.log(readFileSync(saved, "utf8").trim());
      continue;
    }
    const base = await one(id, mode, "base", baseDist);
    const head = await one(id, mode, "head", headDist);
    const line = { pin: id, mode, pinClean: clean(id) };
    for (const [name, r] of [
      ["base", base],
      ["head", head],
    ]) {
      const { graph: _graph, ...shown } = r;
      line[name] = shown;
    }
    if (base.ok && head.ok) {
      const { rows, differences } = compareStores(base.graph, head.graph);
      line.rows = rows;
      line.identical = differences.length === 0;
      if (differences.length) line.differences = differences;
      // Keep the stores only where they differ.
      if (line.identical)
        for (const build of ["base", "head"])
          rmSync(join(out, pinName(id), mode, build, "graph.sqlite"), {
            force: true,
          });
    } else line.identical = null;
    console.log(JSON.stringify(line));
    if (line.identical !== null) writeFileSync(saved, JSON.stringify(line) + "\n");
  }
}
await Promise.all(
  Array.from({ length: Number(jobs) || 1 }, () => worker()),
);
