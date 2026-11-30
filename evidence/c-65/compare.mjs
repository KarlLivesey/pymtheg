// SPDX-License-Identifier: MIT
// node evidence/c-65/compare.mjs BEFORE_DIST AFTER_DIST
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { storeRows } from "../../scripts/reindex/dump.mjs";

const [beforeDist, afterDist] = process.argv.slice(2);
assert.ok(
  beforeDist && afterDist,
  "provide the baseline and candidate dist directories",
);

const files = {
  "package.json": '{"private":true,"workspaces":["packages/*"]}',
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "Bundler",
      target: "ES2022",
    },
    files: ["app.mjs"],
  }),
  "app.mjs": [
    'import { routed } from "workspace-fixture";',
    'export const dep = require("./dep.cjs");',
    "dep.bundled();",
    "routed();",
  ].join("\n"),
  "dep.cjs": "module.exports = { bundled() {} };",
  "packages/fixture/package.json": JSON.stringify({
    name: "workspace-fixture",
    version: "1.0.0",
    types: "./dist/index.d.ts",
    scripts: { build: "tsup" },
  }),
  "packages/fixture/src/index.ts": "export function routed() {}",
};

const scratch = await mkdtemp(join(tmpdir(), "pymtheg-c65-"));
const root = join(scratch, "checkout");

async function index(dist, graph) {
  const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
  const { indexProject, LanguageRegistry, SqliteGraphStore } =
    await load("graph/index.js");
  const { default: typescript, statistics } = await load(
    "graph/languages/typescript/index.js",
  );
  const { graphWork } = await load("graph/work.js");
  const store = new SqliteGraphStore(graph, "c65");
  try {
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    assert.deepEqual(report.failed, []);
    const assumptions = (name) => {
      const link = store
        .links()
        .find(
          (link) =>
            link.file === "app.mjs" &&
            link.kind === "calls" &&
            link.targetName === name,
        );
      assert.equal(link?.resolution, "resolved", name);
      return link.data?.assumes;
    };
    assert.deepEqual(assumptions("dep.bundled"), ["bundler-require"]);
    assert.deepEqual(assumptions("routed"), ["ts-unbuilt-entry-is-src-twin"]);
    assert.equal(statistics.neutralPrograms, 3);
    return { typescript: { ...statistics }, graph: { ...graphWork.counts } };
  } finally {
    store.close();
  }
}

try {
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  const beforeGraph = join(scratch, "before.sqlite");
  const afterGraph = join(scratch, "after.sqlite");
  const beforeWork = await index(beforeDist, beforeGraph);
  const afterWork = await index(afterDist, afterGraph);
  assert.deepEqual(afterWork, beforeWork);
  const beforeRows = storeRows(beforeGraph);
  assert.deepEqual(storeRows(afterGraph), beforeRows);
  const rows = Object.fromEntries(
    Object.entries(beforeRows).map(([table, values]) => [table, values.length]),
  );
  console.log(JSON.stringify({ rows, work: afterWork }, null, 2));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
