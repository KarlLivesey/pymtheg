// SPDX-License-Identifier: MIT
// C-22: a re-index killed at any write boundary — after each committed store
// write in turn — is repaired by ONE normal re-index to exactly a cold index
// of the same tree, and the killed store never reports itself complete.
// Before C-22, a TypeScript re-index killed during its analysis writes left
// files that matched their source hashes but carried stale analysis, and the
// next run reused them for ever. The technique is C-6's: a child process
// that kills itself (test/graph-reindex-kill-child.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import {
  discoverLanguages,
  indexProject,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";

const child = new URL("graph-reindex-kill-child.mjs", import.meta.url).pathname;
const registry = await discoverLanguages();
const graph = (root) => join(root, ".pymtheg/rebuildable/graph.sqlite");
const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
const killAt = (root, n, batchRows) =>
  new Promise((resolve) => {
    const process_ = spawn(
      process.execPath,
      [child, root, String(n), ...(batchRows ? [String(batchRows)] : [])],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    process_.stdout.on("data", (data) => (out += data));
    process_.on("exit", (code, signal) => resolve({ code, signal, out }));
  });

/**
 * Indexes `files`, applies `edit`, and for n = 1, 2, … kills the re-index
 * after its nth write on a fresh copy, then checks one normal re-index
 * against a cold index. Returns the number of write boundaries tried.
 */
async function everyKillPoint(
  files,
  edit,
  batchRows,
  { scoped, typescriptScoped } = {},
) {
  const base = mkdtempSync(join(tmpdir(), "c22-kill-"));
  try {
    const start = join(base, "start");
    write(start, files);
    assert.equal(
      (await executeGraph({ command: "index", root: start })).sync.complete,
      true,
    );
    write(start, edit);
    const project = storeRows(graph(start)).project[0];
    const coldPath = join(base, "cold.sqlite");
    const coldStore = new SqliteGraphStore(coldPath, project);
    try {
      await indexProject(start, registry, coldStore, {
        excludeDirectories: [".pymtheg"],
      });
    } finally {
      coldStore.close();
    }
    const cold = storeRows(coldPath);
    // How many writes the re-index makes when nothing kills it.
    const whole = join(base, "whole");
    cpSync(start, whole, { recursive: true });
    const unkilled = await killAt(whole, 0, batchRows);
    const [, written, committed] =
      /^not killed (\d+) commits (\d+)/.exec(unkilled.out) ?? [];
    const writes = Number(written);
    assert.ok(writes > 0, unkilled.out);
    // With a budget of several writes, batches formed: fewer commits.
    if (batchRows >= 40) assert.ok(Number(committed) < writes, unkilled.out);
    if (scoped !== undefined)
      assert.equal(
        Number(/ scoped (\d+)/.exec(unkilled.out)?.[1]),
        scoped,
        `Rust files re-decided alone: ${unkilled.out}`,
      );
    assert.deepEqual(compareRows(storeRows(graph(whole)), cold), []);
    if (typescriptScoped !== undefined)
      assert.equal(
        Number(/ typescript scoped (\d+)/.exec(unkilled.out)?.[1]),
        typescriptScoped,
        "the unkilled re-index took the scoped TypeScript path",
      );
    for (let n = 1; n <= writes; n++) {
      const root = join(base, `kill-${n}`);
      cpSync(start, root, { recursive: true });
      const killed = await killAt(root, n, batchRows);
      assert.equal(killed.signal, "SIGKILL", `kill ${n}: ${killed.out}`);
      // Only a run whose completion record committed (its last write) is
      // reported complete.
      const status = await executeGraph({ command: "status", root });
      assert.equal(status.sync.complete, n === writes, `kill ${n}: status`);
      const repaired = await executeGraph({ command: "index", root });
      assert.equal(repaired.sync.complete, true, `kill ${n}: repaired`);
      assert.deepEqual(
        compareRows(storeRows(graph(root)), cold),
        [],
        `kill ${n} of ${writes}: one re-index after the kill equals a cold index`,
      );
      rmSync(root, { recursive: true, force: true });
    }
    return writes;
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const tsA = `export function hello(): string {
  return "hello";
}

export function other(): number {
  return 1;
}
`;
test("TypeScript: a re-index killed after any write is repaired by the next one", async (t) => {
  const tried = await everyKillPoint(
    {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: ["src"],
      }),
      "src/a.ts": tsA,
      "src/b.ts":
        'import { hello, other } from "./a";\n\nexport const b = hello() + other();\n',
      "src/c.ts":
        'import { other } from "./a";\n\nexport const c = other() + 1;\n',
    },
    // Moves every declaration of a.ts and renames one export the other files
    // import, so their recorded facts change (moving alone no longer changes
    // them: keys are name paths, C-49).
    {
      "src/a.ts":
        "// moved\n" + tsA.replace("function other", "function renamed"),
    },
  );
  assert.ok(tried >= 6, `write boundaries tried: ${tried}`);
  t.diagnostic(`write boundaries: ${tried}`);
});

test("TypeScript: a killed scoped re-index is repaired by the next one", async (t) => {
  const writes = await everyKillPoint(
    {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: ["src"],
      }),
      "src/a.ts": tsA,
      "src/b.ts":
        'import { hello, other } from "./a";\n\nexport const b = hello() + other();\n',
      "src/c.ts":
        'import { other } from "./a";\n\nexport const c = other() + 1;\n',
      "src/d.ts": "export const unrelated = 1;\n",
    },
    // A body edit below a new leading comment: only a.ts is extracted, and
    // b.ts and c.ts keep their facts with a.ts's moved keys (C-38).
    {
      "src/a.ts":
        "// moved\n" + tsA.replace("  return 1;", "  void 0;\n  return 1;"),
    },
    undefined,
    { typescriptScoped: 1 },
  );
  assert.ok(writes >= 3, `write boundaries tried: ${writes}`);
  t.diagnostic(`write boundaries: ${writes}`);
});

test("Go: a re-index killed after any write is repaired by the next one", async (t) => {
  const tried = await everyKillPoint(
    {
      "go.mod": "module example.com/m\n\ngo 1.22\n",
      "a/a.go": "package a\n\nfunc Hello() error { return nil }\n",
      "b/b.go":
        'package b\n\nimport "example.com/m/a"\n\nfunc B() error { return a.Hello() }\n',
      "b/c.go": "package b\n\nfunc C() error { return B() }\n",
    },
    // A package-level declaration shadows `error` in both files of b.
    { "b/shadow.go": "package b\n\ntype error = int\n" },
  );
  assert.ok(tried >= 6, `write boundaries tried: ${tried}`);
  t.diagnostic(`write boundaries: ${tried}`);
});

test("Go: a killed scoped re-index is repaired by the next one", async (t) => {
  const tried = await everyKillPoint(
    {
      "go.mod": "module example.com/m\n\ngo 1.22\n",
      "a/a.go": "package a\nfunc Existing() {}\n",
      "b/b.go":
        'package b\nimport "example.com/m/a"\nfunc Use() { a.Added() }\n',
      "independent/other.go": "package independent\nfunc Unrelated() {}\n",
    },
    { "a/a.go": "package a\nfunc Existing() {}\nfunc Added() {}\n" },
  );
  assert.ok(tried >= 3, `write boundaries tried: ${tried}`);
  t.diagnostic(`write boundaries: ${tried}`);
});

test("Go: a killed body edit with promoted method facts is repaired by one index", async (t) => {
  const body = "package p\nfunc Call(c Carrier) int { return c.M() }\n";
  const tried = await everyKillPoint(
    {
      "a.go": body,
      "b.go":
        "package p\ntype I interface{ M() int }\ntype Base struct{}\nfunc (Base) M() int { return 1 }\ntype Carrier struct { Base }\ntype Empty struct{}\n",
    },
    { "a.go": body.replace("return c.M()", "return c.M() + 1") },
  );
  assert.ok(tried >= 3, `write boundaries tried: ${tried}`);
  t.diagnostic(`write boundaries: ${tried}`);
});

test("Rust: a re-index killed after any write is repaired by the next one", async (t) => {
  const tried = await everyKillPoint(
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": "pub mod a;\npub mod b;\npub mod c;\n",
      "src/a.rs": "pub fn hello() -> u32 {\n    1\n}\n",
      "src/b.rs":
        "use crate::a::hello;\n\npub fn b() -> u32 {\n    hello()\n}\n",
      "src/c.rs":
        "use crate::a::*;\n\npub fn c() -> u32 {\n    hello() + 1\n}\n",
    },
    // The target moves behind a cfg: both callers' facts change.
    {
      "src/a.rs": '#[cfg(feature = "x")]\npub fn hello() -> u32 {\n    1\n}\n',
    },
  );
  assert.ok(tried >= 6, `write boundaries tried: ${tried}`);
  t.diagnostic(`write boundaries: ${tried}`);
});

for (const [name, edit] of [
  ["leading", (a) => "// moved\n" + a],
  ["trailing", (a) => a + "// trailing\n"],
])
  test(`Rust: a killed scoped re-index with a ${name} comment is repaired by the next one`, async (t) => {
    const a = "pub fn hello() -> u32 {\n    1\n}\n";
    const tried = await everyKillPoint(
      {
        "Cargo.toml":
          '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
        "src/lib.rs": "pub mod a;\npub mod b;\n",
        "src/a.rs": a,
        "src/b.rs":
          "use crate::a::hello;\n\npub fn b() -> u32 {\n    hello()\n}\n",
      },
      // A comment keeps a.rs's surface: only a.rs is re-decided.
      { "src/a.rs": edit(a) },
      undefined,
      { scoped: 1 },
    );
    assert.ok(tried >= 3, `write boundaries tried: ${tried}`);
    t.diagnostic(`write boundaries: ${tried}`);
  });

// C-37: the same edits with write batches of a few rows, so each run has
// several batch boundaries (a batch commits once it reaches the budget, and
// the rest at the end of its scope). Every boundary is a kill point.
for (const [language, files, edit, scoped] of [
  [
    "TypeScript",
    {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: ["src"],
      }),
      "src/a.ts": tsA,
      "src/b.ts":
        'import { hello, other } from "./a";\n\nexport const b = hello() + other();\n',
      "src/c.ts":
        'import { other } from "./a";\n\nexport const c = other() + 1;\n',
    },
    { "src/a.ts": "// moved\n" + tsA },
  ],
  [
    "Go",
    {
      "go.mod": "module example.com/m\n\ngo 1.22\n",
      "a/a.go": "package a\n\nfunc Hello() error { return nil }\n",
      "b/b.go":
        'package b\n\nimport "example.com/m/a"\n\nfunc B() error { return a.Hello() }\n',
      "b/c.go": "package b\n\nfunc C() error { return B() }\n",
    },
    { "b/shadow.go": "package b\n\ntype error = int\n" },
  ],
  // C-36 under C-37: a scoped Rust re-index (one file re-decided alone) in
  // write batches, killed at every boundary.
  [
    "Rust (scoped, leading comment)",
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": "pub mod a;\npub mod b;\npub mod c;\n",
      "src/a.rs": "pub fn hello() -> u32 {\n    1\n}\n",
      "src/b.rs":
        "use crate::a::hello;\n\npub fn b() -> u32 {\n    hello()\n}\n",
      "src/c.rs":
        "use crate::a::hello;\n\npub fn c() -> u32 {\n    hello() + 1\n}\n",
    },
    { "src/a.rs": "// moved\npub fn hello() -> u32 {\n    1\n}\n" },
    1,
  ],
  [
    "Rust (scoped, trailing comment)",
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": "pub mod a;\npub mod b;\npub mod c;\n",
      "src/a.rs": "pub fn hello() -> u32 {\n    1\n}\n",
      "src/b.rs":
        "use crate::a::hello;\n\npub fn b() -> u32 {\n    hello()\n}\n",
      "src/c.rs":
        "use crate::a::hello;\n\npub fn c() -> u32 {\n    hello() + 1\n}\n",
    },
    { "src/a.rs": "pub fn hello() -> u32 {\n    1\n}\n// trailing\n" },
    1,
  ],
]) {
  // 5 rows: most writes commit alone. 40 rows: a batch holds several writes,
  // so some kill points fall inside an open batch, before its commit.
  for (const rows of [5, 40])
    test(`${language}: a re-index in write batches of ${rows} rows killed at any boundary is repaired by the next one`, async (t) => {
      const tried = await everyKillPoint(
        files,
        edit,
        rows,
        scoped === undefined ? {} : { scoped },
      );
      assert.ok(tried >= 6, `write boundaries tried: ${tried}`);
      t.diagnostic(`write boundaries: ${tried}`);
    });
}
