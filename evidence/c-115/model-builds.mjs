// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [scratch, source] = process.argv.slice(2);
const { storeRows, compareRows } = await import(
  pathToFileURL(join(source, "scripts/reindex/dump.mjs"))
);
const measurementsDirectory = mkdtempSync(join(scratch, "model-proof-"));
const configurations = {};
for (const build of ["before", "after"]) {
  const dist = join(scratch, build, "dist");
  const model = join(dist, "graph/languages/typescript/project.js");
  const text = readFileSync(model, "utf8");
  const anchor = "const programBudget = { characters: budgetCharacters };";
  assert.equal(text.split(anchor).length, 2);
  const instrumented = "globalThis.c115ModelBuilds++;\n" + anchor;
  if (!text.includes(instrumented))
    writeFileSync(model, text.replace(anchor, instrumented));
  configurations[build] = {
    ...(await import(pathToFileURL(join(dist, "graph/index.js")))),
    typescript: (await import(pathToFileURL(join(
      dist, "graph/languages/typescript/index.js",
    )))).default,
  };
}

const healthy = {
  "src/target.ts": "export function target() {}\n",
  "src/main.ts": 'import { target } from "./target";\ntarget();\n',
};
const cases = {
  syntax: {
    ...healthy,
    "invalid.js": "let value: number = 1;\n",
  },
  syntaxWithInstalled: {
    ...healthy,
    "invalid.js": "let value: number = 1;\n",
    "src/external.ts": 'import { external } from "example";\nexternal();\n',
    "node_modules/example/package.json": '{"name":"example","version":"1.0.0","types":"index.d.ts"}\n',
    "node_modules/example/index.d.ts": "export declare function external(): void;\n",
  },
  brokenConfig: {
    ...healthy,
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        allowJs: true,
        checkJs: true,
        noEmit: true,
      },
      include: ["src"],
    }),
    "examples/tsconfig.json": '{"extends":"./.generated/tsconfig.json","include":["."]}\n',
    "examples/app.ts": "export const app = 1;\n",
  },
  clean: healthy,
};
const measurements = {};
for (const [name, files] of Object.entries(cases)) {
  const root = join(measurementsDirectory, "fixtures", name);
  for (const [file, text] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  let baseline;
  const observed = {};
  for (const [build, api] of Object.entries(configurations)) {
    const path = join(measurementsDirectory, name + "-" + build + ".sqlite");
    const store = new api.SqliteGraphStore(path, "c115-fixture");
    const registry = new api.LanguageRegistry([api.typescript]);
    try {
      const counts = [];
      const reports = [];
      for (const stage of ["cold", "warm"]) {
        globalThis.c115ModelBuilds = 0;
        const report = await api.indexProject(root, registry, store);
        counts.push(globalThis.c115ModelBuilds);
        reports.push({ stage, failed: report.failedFileCount, paths: report.analysisPaths });
        const rows = storeRows(path);
        if (stage === "cold" && build === "before") baseline = rows;
        assert.deepEqual(compareRows(baseline, rows), [], name + " " + build + " " + stage);
      }
      observed[build] = { counts, reports };
    } finally {
      store.close();
    }
  }
  assert.deepEqual(observed.before.reports, observed.after.reports, name);
  const expected = name.startsWith("syntax") ? [[1,2],[1,1]]
    : name === "brokenConfig" ? [[1,1],[1,1]] : [[1,0],[1,0]];
  assert.deepEqual([observed.before.counts, observed.after.counts], expected, name);
  measurements[name] = { ...observed, identicalStoredRows: true };
}
console.log(JSON.stringify({ node: process.version, measurements }, null, 2));
