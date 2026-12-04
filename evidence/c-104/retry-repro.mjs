// SPDX-License-Identifier: MIT
// Reproduce stored diagnostics with one captured file in the production analyzer.
// The first argument must point to a disposable copy of the C-82 build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [dist, graph] = process.argv.slice(2);
const moduleFile = resolve(dist, "graph/languages/typescript/index.js");
const require = createRequire(moduleFile);
assert.equal(require("typescript").version, "5.9.3");
const original = readFileSync(moduleFile, "utf8");
const needle = "return { drop: compilerFailure(error), blame: askedFile() };";
assert.equal(original.split(needle).length, 2);
writeFileSync(
  moduleFile,
  original.replace(
    needle,
    `{ globalThis.c104CompilerStack = error.stack; ${needle} }`,
  ),
);

const graphUrl = pathToFileURL(resolve(graph));
graphUrl.searchParams.set("immutable", "1");
const db = new DatabaseSync(graphUrl, { readOnly: true });
const { typescriptModule } = await import(pathToFileURL(moduleFile));
const paths = [
  "tsc/testdata/baselines/reference/compiler/sourceMapValidationStatements.js",
  "tsc/testdata/baselines/reference/conformance/dynamicImportDefer(module=commonjs).js",
  "tsc/testdata/baselines/reference/compiler/2dArrays.js",
];
try {
  const observations = [];
  for (const path of paths) {
    globalThis.c104CompilerStack = undefined;
    const row = db
      .prepare("select body from graph_files where path=?")
      .get(path);
    const old = JSON.parse(row.body);
    const hash = createHash("sha256").update(old.text).digest("hex");
    assert.equal(hash, old.hash);
    const module = typescriptModule();
    assert.equal(module.version, "58+typescript-5.9.3");
    const analyzed = await module.analyze({
      projectId: "bounded-diagnostic",
      files: [
        {
          ...old,
          result: { status: "clean", diagnostics: [], links: [], symbols: [] },
        },
      ],
      contextFiles: [],
      changedContextFiles: [],
      changedFiles: [path],
      firstIndex: true,
    });
    const results = Array.isArray(analyzed) ? analyzed : analyzed.files;
    assert.equal(results.length, 1);
    const result = results[0].result;
    observations.push({
      path,
      hash,
      storedStatus: old.result.status,
      observedStatus: result.status,
      storedDiagnostics: old.result.diagnostics,
      observedDiagnostics: result.diagnostics,
      compilerFrames: (globalThis.c104CompilerStack ?? "")
        .split("\n")
        .slice(1)
        .map((line) => /^\s+at (.*?) \(/.exec(line)?.[1] ?? null),
    });
  }
  const [transient, compiler, syntax] = observations;
  assert.equal(transient.observedStatus, "clean");
  assert.deepEqual(transient.observedDiagnostics, []);
  assert.equal(compiler.observedStatus, "failed");
  assert.deepEqual(compiler.observedDiagnostics, compiler.storedDiagnostics);
  assert.ok(compiler.compilerFrames.includes("receiverCauses"));
  assert.equal(syntax.observedStatus, "failed");
  assert.deepEqual(syntax.observedDiagnostics, syntax.storedDiagnostics);
  console.log(JSON.stringify({ node: process.version, observations }, null, 2));
} finally {
  db.close();
  writeFileSync(moduleFile, original);
}
