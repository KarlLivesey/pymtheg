// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript, {
  statistics,
} from "../dist/graph/languages/typescript/index.js";

const assignment =
  "class Outer {}\nOuter.Inner = class { run() { return 1; } };";
const namespace =
  "namespace Outer { export namespace Inner { export function make() { return 2; } } }";

async function index(files) {
  const dir = await mkdtemp(join(tmpdir(), "pym-merged-namespace-"));
  const store = new SqliteGraphStore(":memory:", "merged-namespace");
  try {
    for (const [path, text] of Object.entries(files)) {
      await writeFile(join(dir, path), text);
    }
    const before = statistics.programs;
    const report = await indexProject(
      dir,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    return {
      programs: statistics.programs - before,
      files: new Map(store.files().map((file) => [file.path, file.result])),
      links: store.links(),
      symbols: new Map(
        store.findSymbols().map((symbol) => [symbol.id, symbol]),
      ),
    };
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("one merged namespace assertion fails its declarer and keeps the consumers", async () => {
  const result = await index({
    "a-expando.js": assignment,
    "b-namespace.ts": namespace,
    "c-make.ts": "const made = Outer.Inner.make();",
    "d-new.ts": "const instance = new Outer.Inner();",
    "e-run.js": "var ran = new Outer.Inner().run();",
    "f-control.ts": "function control() { return 3; }",
    "g-control-use.ts": "const value = control();",
  });
  assert.equal(result.programs, 2);
  const failures = [...result.files].filter(
    ([, file]) => file.status === "failed",
  );
  assert.deepEqual(
    failures.map(([path]) => path),
    ["b-namespace.ts"],
  );
  assert.match(
    failures[0][1].diagnostics[0].message,
    /a JavaScript property assignment and a TypeScript namespace/,
  );
  for (const path of ["c-make.ts", "d-new.ts", "e-run.js"]) {
    const call = result.links.find(
      (link) => link.file === path && link.kind === "calls",
    );
    assert.ok(call, path);
    assert.equal(call.resolution, "unresolved", path);
  }
  const control = result.links.find(
    (link) => link.file === "g-control-use.ts" && link.kind === "calls",
  );
  assert.equal(control.resolution, "resolved");
  assert.equal(result.symbols.get(control.targetId).file, "f-control.ts");
});

/** Unresolved because of the failed namespace file, with no target named. */
function failedByNamespace(link, what) {
  assert.ok(link, what);
  assert.equal(link.resolution, "unresolved", what);
  assert.equal(link.targetId ?? null, null, what);
  assert.deepEqual(link.candidates ?? [], [], what);
  assert.equal(link.data.reason, "invalid-code", what);
  assert.equal(link.data.cause.file, "b-namespace.ts", what);
}

const backing =
  "class Outer {}\nclass Backing { static make() { return 1; } }\nOuter.Inner = Backing;";

test("a member the failed namespace also declares is not given the surviving target", async () => {
  const result = await index({
    "a-expando.js": backing,
    "b-namespace.ts": namespace,
    "c-new.ts": "const instance = new Outer.Inner();",
    "d-make.ts": "const result = Outer.Inner.make();",
    "e-alias.js": "var I = Outer.Inner;",
    "f-alias-make.js": "var aliased = I.make();",
  });
  assert.equal(result.programs, 2);
  assert.equal(result.files.get("b-namespace.ts").status, "failed");
  for (const path of ["d-make.ts", "f-alias-make.js"])
    failedByNamespace(
      result.links.find((link) => link.file === path && link.kind === "calls"),
      path,
    );
});

test("a script class no failed file declares keeps its member target", async () => {
  const result = await index({
    "a-expando.js": backing,
    "b-namespace.ts": namespace,
    "c-new.ts": "const instance = new Outer.Inner();",
    "d-make.ts": "const result = Backing.make();",
  });
  assert.equal(result.files.get("b-namespace.ts").status, "failed");
  const make = result.links.find(
    (link) => link.file === "d-make.ts" && link.kind === "calls",
  );
  assert.equal(make.resolution, "resolved");
  const { file, name } = result.symbols.get(make.targetId);
  assert.deepEqual({ file, name }, { file: "a-expando.js", name: "make" });
});

test("the same member name in a different merge does not identify the warm-up failure", async () => {
  const result = await index({
    "a-expando.js": assignment,
    "b-namespace.ts": namespace,
    "c-new.ts": "const instance = new Outer.Inner();",
    "d-other-expando.js": assignment.replaceAll("Outer", "Other"),
    "e-other-namespace.ts": namespace.replaceAll("Outer", "Other"),
  });
  assert.equal(result.programs, 2);
  assert.equal(result.files.get("b-namespace.ts").status, "failed");
  assert.equal(result.files.get("c-new.ts").status, "clean");
  assert.equal(result.files.get("d-other-expando.js").status, "clean");
  assert.equal(result.files.get("e-other-namespace.ts").status, "clean");
});

test("ordinary namespaces and a merge bound with the assignment last remain readable", async () => {
  for (const files of [
    {
      "b-namespace.ts": namespace,
      "c-make.ts": "const made = Outer.Inner.make();",
    },
    {
      "a-namespace.ts": namespace,
      "b-expando.js": assignment,
      "c-make.ts": "const made = Outer.Inner.make();",
    },
  ]) {
    const result = await index(files);
    assert.equal(result.programs, 1);
    assert.ok(
      [...result.files.values()].every((file) => file.status !== "failed"),
    );
    if (Object.keys(files).length === 2) {
      const make = result.links.find(
        (link) => link.file === "c-make.ts" && link.kind === "calls",
      );
      assert.equal(make.resolution, "resolved");
      assert.equal(result.symbols.get(make.targetId).file, "b-namespace.ts");
    }
  }
});
