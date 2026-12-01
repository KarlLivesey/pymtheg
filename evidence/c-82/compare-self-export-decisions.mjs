// SPDX-License-Identifier: MIT
// C-82: compares Deno selection and self-export decisions of two builds for
// every bare import specifier written in every captured file of a graph,
// with and without TypeScript ownership.
// Usage: node compare-self-export-decisions.mjs BASE_DIST CANDIDATE_DIST GRAPH
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [base, candidate, graph] = process.argv.slice(2);
const load = (dist) =>
  import(pathToFileURL(resolve(dist, "graph/languages/typescript/deno.js")));
const [old, next] = await Promise.all([load(base), load(candidate)]);
const db = new DatabaseSync(graph, { readOnly: true });
const contexts = db
  .prepare("SELECT body FROM graph_contexts")
  .all()
  .map(({ body }) => JSON.parse(body))
  .filter(({ dependency }) => dependency === undefined);
const files = db
  .prepare("SELECT path, json_extract(body,'$.text') AS text FROM graph_files")
  .all();
db.close();
const manifests = new Map();
for (const context of contexts)
  if (context.path === "package.json" || context.path.endsWith("/package.json")) {
    const directory = context.path.includes("/") ? context.path.slice(0, context.path.lastIndexOf("/")) : ".";
    let json;
    try { json = JSON.parse(context.text.replace(/^﻿/, "")); } catch { /* unreadable */ }
    manifests.set(directory, context.status === "clean" && json && typeof json === "object" ? json : undefined);
  }
const sources = new Set(files.map(({ path }) => path));
const selfExports = { manifests, hasSource: (path) => sources.has(path) };
const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"'.\/][^"']*)["']/g;
let decisions = 0, selfTargets = 0;
for (const owned of [false, true]) {
  const before = old.denoImports(contexts, () => owned, selfExports);
  const after = next.denoImports(contexts, () => owned, selfExports);
  for (const { path, text } of files) {
    if (!/\.[cm]?[jt]sx?$/.test(path) || typeof text !== "string") continue;
    for (const specifier of new Set([...text.matchAll(pattern)].map((m) => m[1]))) {
      const a = [before.select(specifier, path), before.selfExport(specifier, path)];
      const b = [after.select(specifier, path), after.selfExport(specifier, path)];
      assert.deepEqual(b, a, `${path} ${specifier} owned=${owned}`);
      decisions++;
      if (a[1] !== undefined) selfTargets++;
    }
  }
}
console.log(JSON.stringify({ files: files.length, decisions, selfExportTargets: selfTargets }));
