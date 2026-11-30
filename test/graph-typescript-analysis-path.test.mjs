// SPDX-License-Identifier: MIT
// C-38A: the index command's report says which TypeScript analysis path ran.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SqliteGraphStore } from "../dist/graph/store.js";
import { LanguageRegistry } from "../dist/graph/index.js";
import { executeGraph } from "../dist/graph/commands.js";
import { formatGraph } from "../dist/cli/graph.js";
import typescript from "../dist/graph/languages/typescript/index.js";

test("the index report names the TypeScript analysis path", async () => {
  const root = await mkdtemp(join(tmpdir(), "c38a-path-"));
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const f = "export function f(): string {\n  return 'f';\n}\n";
  try {
    await write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
        },
        include: ["src"],
      }),
    );
    await write("src/f.ts", f);
    await write("src/g.ts", 'import { f } from "./f";\nf().toUpperCase();\n');
    const registry = new LanguageRegistry([typescript]);
    let text = "";
    const index = async () => {
      const response = await executeGraph(
        { command: "index", root },
        { registry },
      );
      assert.equal(response.status, "ok");
      text = formatGraph(response);
      return response.sync.report?.analysisPaths;
    };
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", note: "no previous index" },
    ]);
    assert.match(text, /^Analysis typescript: full \(no previous index\)$/m);
    // Nothing changed: the stored results are reused, no program built.
    // With the production modules a no-edit index takes the verified
    // shortcut (C-33) instead, which reports `reused` too (tested below).
    assert.deepEqual(await index(), [{ module: "typescript", path: "reused" }]);
    assert.match(text, /^Analysis typescript: reused$/m);
    // A body edit preserves the surface, so only the edited file is extracted.
    await write(
      "src/f.ts",
      f.replace("  return 'f';", "  void 0;\n  return 'f';"),
    );
    assert.deepEqual(await index(), [{ module: "typescript", path: "scoped" }]);
    assert.match(text, /^Analysis typescript: scoped$/m);
    await write("src/f.ts", f + "export const g = 1;\n");
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", declined: ["syntactic surface"] },
    ]);
    assert.match(
      text,
      /^Analysis typescript: full \(scoped declined: syntactic surface\)$/m,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
/** The real CLI's `graph index`: its JSON response and, from a second
 * copy of the same steps, its printed text (see `steps`). */
function cliIndex(root, json) {
  const result = spawnSync(
    process.execPath,
    [cli, "graph", "index", ...(json ? ["--json"] : []), "--root", root],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return result.stdout;
}
/**
 * Runs `steps` (each writes files, then indexes) twice, in two copies of a
 * project: once reading the JSON report's `analysisPaths`, once the
 * printed `Analysis` lines.
 */
async function bothWays(files, steps) {
  const out = { json: [], text: [] };
  for (const mode of ["json", "text"]) {
    const root = await mkdtemp(join(tmpdir(), "c38a-cli-"));
    try {
      const write = async (path, text) => {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      };
      for (const [path, text] of Object.entries(files)) await write(path, text);
      for (const step of steps) {
        await step(write, root);
        const stdout = cliIndex(root, mode === "json");
        out[mode].push(
          mode === "json"
            ? (JSON.parse(stdout).sync.report?.analysisPaths ?? null)
            : stdout.split("\n").filter((line) => line.startsWith("Analysis ")),
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  return out;
}

test("Go-only and Rust-only projects report no analysis path, cold and after an edit (real CLI)", async () => {
  const projects = {
    go: {
      files: {
        "go.mod": "module example.com/app\n\ngo 1.22\n",
        "main.go":
          "package main\n\nfunc helper() {}\n\nfunc main() { helper() }\n",
      },
      edit: [
        "main.go",
        "package main\n\nfunc helper() {}\n\nfunc main() {\n\thelper()\n}\n",
      ],
    },
    rust: {
      files: {
        "Cargo.toml": '[package]\nname="app"\nedition="2021"\n',
        "src/lib.rs": "fn helper() {}\npub fn entry() { helper(); }\n",
      },
      edit: [
        "src/lib.rs",
        "fn helper() {}\npub fn entry() {\n    helper();\n}\n",
      ],
    },
  };
  for (const [name, { files, edit }] of Object.entries(projects)) {
    const got = await bothWays(files, [
      async () => {},
      async (write) => write(...edit),
      async () => {},
    ]);
    assert.deepEqual(
      got,
      { json: [null, null, null], text: [[], [], []] },
      name,
    );
  }
});

test("a TypeScript index after a run stopped during analysis is full, not a first index (real CLI)", async () => {
  const f = "export function f(): string {\n  return 'f';\n}\n";
  const got = await bothWays(
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
        },
        include: ["src"],
      }),
      "src/f.ts": f,
      "src/g.ts": 'import { f } from "./f";\nf().toUpperCase();\n',
    },
    [
      async () => {},
      // An edit, then a run that claims the store before analysis and is
      // stopped there: its mark stays, as after a signal or a crash.
      async (write, root) => {
        await write("src/f.ts", f.replace("  return", "  void 0;\n  return"));
        const store = new SqliteGraphStore(
          join(root, ".pymtheg/rebuildable/graph.sqlite"),
        );
        try {
          store.beginIndexRun();
          store.claimIndexRun();
        } finally {
          store.close();
        }
      },
    ],
  );
  assert.deepEqual(got, {
    json: [
      [{ module: "typescript", path: "full", note: "no previous index" }],
      [{ module: "typescript", path: "full", declined: ["no previous facts"] }],
    ],
    text: [
      ["Analysis typescript: full (no previous index)"],
      ["Analysis typescript: full (scoped declined: no previous facts)"],
    ],
  });
});

test("a one-file TypeScript project: a first index, scoped and full edits, and a no-edit index through the verified shortcut (real CLI)", async () => {
  const a = "export function a(): number {\n  return 1;\n}\n";
  const got = await bothWays(
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
        },
        include: ["."],
      }),
      "a.ts": a,
    },
    [
      async () => {},
      async (write) =>
        write("a.ts", a.replace("  return", "  void 0;\n  return")),
      // The only file's record is new after the edit: the note still
      // comes from the store's history.
      async (write) => write("a.ts", a.replace("return 1", "return 2")),
      async () => {},
    ],
  );
  assert.deepEqual(got, {
    json: [
      [{ module: "typescript", path: "full", note: "no previous index" }],
      [{ module: "typescript", path: "scoped" }],
      [{ module: "typescript", path: "full", declined: ["syntactic surface"] }],
      [{ module: "typescript", path: "reused" }],
    ],
    text: [
      ["Analysis typescript: full (no previous index)"],
      ["Analysis typescript: scoped"],
      ["Analysis typescript: full (scoped declined: syntactic surface)"],
      ["Analysis typescript: reused"],
    ],
  });
});

// C-62 (a leftover of C-38A's review): a TypeScript store written before
// the `index-completed` record existed, whether its last run finished or
// not, reports `no previous index` once, on its next index, which writes
// the record; later ones report `full`.
test("a TypeScript store from before the index-completed record reports `no previous index` once", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const root = await mkdtemp(join(tmpdir(), "c62-path-"));
  const write = (path, text) =>
    mkdir(dirname(join(root, path)), { recursive: true }).then(() =>
      writeFile(join(root, path), text),
    );
  const graph = join(root, ".pymtheg/rebuildable/graph.sqlite");
  const registry = new LanguageRegistry([typescript]);
  const index = async () => {
    const response = await executeGraph(
      { command: "index", root },
      { registry },
    );
    assert.equal(response.status, "ok");
    return response.sync.report?.analysisPaths?.map(({ module, path, note }) =>
      note ? { module, path, note } : { module, path },
    );
  };
  /** The store as an older build left it: no record; maybe a run unfinished. */
  const older = (unfinished) => {
    const db = new DatabaseSync(graph);
    // Before C-38, a TypeScript-only store also had no analysis receipt.
    db.exec(
      "DELETE FROM graph_meta WHERE key IN ('index-completed', 'analysis-complete')",
    );
    if (unfinished)
      db.exec(
        "INSERT INTO graph_meta VALUES ('index-run','interleaved') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      );
    db.close();
  };
  try {
    await write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
    );
    await write("src/f.ts", "export const f = 1;\n");
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", note: "no previous index" },
    ]);
    for (const unfinished of [false, true]) {
      older(unfinished);
      await write("src/f.ts", `export const f = ${unfinished ? 2 : 4};\n`);
      assert.deepEqual(
        await index(),
        [{ module: "typescript", path: "full", note: "no previous index" }],
        `once (last run ${unfinished ? "unfinished" : "finished"})`,
      );
      await write("src/f.ts", `export const f = ${unfinished ? 3 : 5};\n`);
      assert.deepEqual(await index(), [{ module: "typescript", path: "full" }]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Opus review: a store with Go files beside TypeScript ones, written before
// the record existed. Its last run finished: Go's completed analysis counts
// as a finished run, so the next index reports no note. Its last run did
// not finish: `no previous index` once.
test("a Go and TypeScript store from before the index-completed record: no note if its last run finished, `no previous index` once if not", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { discoverLanguages } = await import("../dist/graph/index.js");
  const root = await mkdtemp(join(tmpdir(), "c62-path-go-"));
  const write = (path, text) =>
    mkdir(dirname(join(root, path)), { recursive: true }).then(() =>
      writeFile(join(root, path), text),
    );
  const graph = join(root, ".pymtheg/rebuildable/graph.sqlite");
  const registry = await discoverLanguages();
  const index = async () => {
    const response = await executeGraph(
      { command: "index", root },
      { registry },
    );
    return (response.sync.report?.analysisPaths ?? [])
      .filter((path) => path.module === "typescript")
      .map(({ module, path, note }) =>
        note ? { module, path, note } : { module, path },
      );
  };
  const older = (unfinished) => {
    const db = new DatabaseSync(graph);
    db.exec("DELETE FROM graph_meta WHERE key='index-completed'");
    // Keep only Go's analysis receipt, as the older build would have.
    const receipt = db
      .prepare("SELECT value FROM graph_meta WHERE key='analysis-complete'")
      .get();
    const go = JSON.parse(receipt.value).filter(([module]) => module === "go");
    assert.equal(go.length, 1);
    db.prepare(
      "UPDATE graph_meta SET value=? WHERE key='analysis-complete'",
    ).run(JSON.stringify(go));
    if (unfinished)
      db.exec(
        "INSERT INTO graph_meta VALUES ('index-run','interleaved') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      );
    db.close();
  };
  try {
    await write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
    );
    await write("src/f.ts", "export const f = 1;\n");
    await write("go.mod", "module example.com/m\n\ngo 1.22\n");
    await write("a/a.go", "package a\n\nfunc A() int { return 1 }\n");
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", note: "no previous index" },
    ]);
    older(false);
    await write("src/f.ts", "export const f = 2;\n");
    assert.deepEqual(await index(), [{ module: "typescript", path: "full" }]);
    older(true);
    await write("src/f.ts", "export const f = 3;\n");
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", note: "no previous index" },
    ]);
    await write("src/f.ts", "export const f = 4;\n");
    assert.deepEqual(await index(), [{ module: "typescript", path: "full" }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
