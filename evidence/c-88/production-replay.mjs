// Exact ordinary CLI commands on an owned copy of a retained input.
import assert from "node:assert/strict";
import { join, resolve, dirname } from "node:path";
import {
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync, backup } from "node:sqlite";
import { measured } from "../../scripts/sweep/run.mjs";
import { execFileSync } from "node:child_process";
const [root, release, out, mode, referencePath] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
assert.equal(
  execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim(),
  "63c1adaf0e2713bf772f07356c568441f310ad46",
);
const graph = join(root, ".pymtheg/rebuildable/graph.sqlite");
let db = new DatabaseSync(referencePath ?? graph, { readOnly: true });
const projectId = db
  .prepare("SELECT value FROM graph_meta WHERE key='project'")
  .get().value;
await backup(db, join(out, "reference.sqlite"));
db.close();
assert.ok(!/max[-_]old[-_]space[-_]size/.test(process.env.NODE_OPTIONS ?? ""));
// This root is our copied checkout; the shared source is never passed here.
assert.ok(resolve(root).includes("/scratch/"));
rmSync(join(root, ".pymtheg/rebuildable"), { recursive: true, force: true });
mkdirSync(dirname(graph), { recursive: true });
const { SqliteGraphStore } = await import(
  pathToFileURL(join(release, "dist/graph/store.js"))
);
const empty = new SqliteGraphStore(graph, projectId);
assert.equal(empty.counts().files, 0);
empty.close();
const env = {
  ...process.env,
  PYMTHEG_CONFIG_HOME: join(out, "config"),
  PYMTHEG_CACHE_HOME: join(out, "cache"),
};
const records = [];
for (const phase of ["cold", "warm"]) {
  const cli = [
    join(release, "dist/cli/main.js"),
    "graph",
    "index",
    "--root",
    ".",
    "--json",
  ];
  const command = mode === "installed" ? "unshare" : process.execPath,
    args =
      mode === "installed"
        ? ["--user", "--map-root-user", "--net", "--", process.execPath, ...cli]
        : cli;
  const processReport = await measured({
    command,
    args,
    cwd: root,
    log: join(out, phase),
    seconds: 3600,
    env,
  });
  const report = JSON.parse(readFileSync(join(out, phase + ".out")));
  assert.ok([0, 2].includes(processReport.code), JSON.stringify(processReport));
  assert.equal(report.exitCode, processReport.code);
  assert.equal(report.schema, "pymtheg.graph/v1");
  db = new DatabaseSync(graph, { readOnly: true });
  assert.equal(
    db.prepare("SELECT value FROM graph_meta WHERE key='project'").get().value,
    projectId,
  );
  await backup(db, join(out, phase + ".sqlite"));
  db.close();
  const record = {
    phase,
    process: processReport,
    status: report.status,
    counts: report.counts,
    sync: report.sync,
    modules: report.modules,
  };
  records.push(record);
  console.log(
    JSON.stringify({
      phase,
      process: processReport,
      status: report.status,
      counts: report.counts,
      syncMode: report.sync.mode,
    }),
  );
}
writeFileSync(
  join(out, "records.json"),
  JSON.stringify(
    {
      mode,
      projectId,
      identityControl:
        "empty standard store seeded only with reference project ID",
      heap: "default",
      records,
    },
    null,
    2,
  ),
);
