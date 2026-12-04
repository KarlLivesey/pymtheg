// SPDX-License-Identifier: MIT
// C1: each module's resolver receives only its own module's files and
// symbols. Go also receives the directories of every stored file (its one
// declared cross-module fact). On a mixed Go + Rust + TypeScript project, the
// Go and Rust inputs stay the same size however many TypeScript files there
// are, in a plain index and in an index session (kept inputs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import {
  indexProject,
  IndexSession,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import go from "../dist/graph/languages/go/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";

function tree(tsFiles) {
  const base = mkdtempSync(join(tmpdir(), "c1-"));
  const root = join(base, "tree");
  const files = {
    "go.mod": "module example.com/mixed\n\ngo 1.22\n",
    "go/code.go":
      "package g\n\nfunc Leaf() {}\nfunc Mid() { Leaf() }\nfunc Shared() {}\n",
    "go/more.go": "package g\n\nfunc Top() { Mid() }\n",
    "Cargo.toml": '[package]\nname = "mixed"\nversion = "0.1.0"\n',
    "src/lib.rs":
      "pub fn leaf_rust() {}\npub fn mid_rust() { leaf_rust(); }\npub fn Shared() {}\n",
    "tsconfig.json": '{"compilerOptions":{"strict":true}}\n',
  };
  for (let index = 0; index < tsFiles; index++)
    files[`ts/f${index}.ts`] =
      `export function Shared${index}() {}\nexport function Use${index}() { Shared${index}(); }\n`;
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  return { base, root, write };
}

/** The registry, with each resolver's input recorded per module. */
function recording() {
  const seen = new Map();
  const wrap = (module) => ({
    ...module,
    resolve: (context) => {
      const list = seen.get(module.id) ?? [];
      list.push({
        files: context.files.map((file) => `${file.module}:${file.path}`),
        symbols: context.symbols.length,
        symbolModules: [...new Set(context.symbols.map((s) => s.module))],
        directories: context.directories,
      });
      seen.set(module.id, list);
      return module.resolve(context);
    },
  });
  return {
    seen,
    registry: new LanguageRegistry([wrap(go), wrap(rust), wrap(typescript)]),
  };
}

async function plainIndex(tsFiles) {
  const { base, root } = tree(tsFiles);
  const { seen, registry } = recording();
  const store = new SqliteGraphStore(join(base, "graph.sqlite"));
  try {
    await indexProject(root, registry, store);
  } finally {
    store.close();
  }
  return seen;
}

async function sessionIndex(tsFiles) {
  const { root, write } = tree(tsFiles);
  const { seen, registry } = recording();
  const session = new IndexSession({ registry });
  const index = () => executeGraph({ command: "index", root }, { session });
  await index();
  // A Go body edit: the second run reads kept inputs plus that file.
  write("go/more.go", "package g\n\nfunc Top() { Mid(); Leaf() }\n");
  await index();
  return seen;
}

const goFiles = ["go:go/code.go", "go:go/more.go"];
const rustFiles = ["rust:src/lib.rs"];

for (const [name, run, runs] of [
  ["a plain index", plainIndex, 1],
  ["an index session", sessionIndex, 2],
])
  test(`${name}: each resolver gets only its own module, whatever the TypeScript file count`, async () => {
    const small = await run(1);
    const large = await run(25);
    for (const seen of [small, large]) {
      const goInputs = seen.get("go");
      const rustInputs = seen.get("rust");
      assert.equal(goInputs?.length, runs);
      assert.ok(rustInputs?.length >= 1);
      for (const input of goInputs) {
        assert.deepEqual(input.files, goFiles);
        assert.deepEqual(input.symbolModules, ["go"]);
        // Every stored file's directory, TypeScript and Rust included.
        assert.deepEqual(input.directories, ["go", "src", "ts"]);
      }
      for (const input of rustInputs) {
        assert.deepEqual(input.files, rustFiles);
        assert.deepEqual(input.symbolModules, ["rust"]);
        assert.equal(input.directories, undefined);
      }
      for (const input of seen.get("typescript")) {
        assert.deepEqual(input.files, []);
        assert.deepEqual(input.symbolModules, ["typescript"]);
      }
    }
    // Twenty-four more TypeScript files: the same Go and Rust inputs.
    assert.deepEqual(large.get("go"), small.get("go"));
    assert.deepEqual(large.get("rust"), small.get("rust"));
    assert.ok(
      large.get("typescript")[0].symbols > small.get("typescript")[0].symbols,
    );
  });

test("a store written without the module indexes re-opens and indexes to the same rows", async () => {
  const { base, root } = tree(3);
  const path = join(base, "graph.sqlite");
  const first = new SqliteGraphStore(path);
  const { registry } = recording();
  await indexProject(root, registry, first);
  const before = {
    files: first.files().map((file) => file.path),
    go: first.findSymbols({ module: "go" }).map((symbol) => symbol.id),
    links: first.links().map((link) => [link.id, link.targetId]),
  };
  first.close();
  // As a store from an earlier build: no module indexes.
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path);
  raw.exec("DROP INDEX graph_file_module; DROP INDEX graph_symbol_module;");
  raw.close();
  const reopened = new SqliteGraphStore(path);
  try {
    await indexProject(root, registry, reopened);
    assert.deepEqual(
      reopened.files().map((file) => file.path),
      before.files,
    );
    assert.deepEqual(
      reopened.findSymbols({ module: "go" }).map((symbol) => symbol.id),
      before.go,
    );
    assert.deepEqual(
      reopened.links().map((link) => [link.id, link.targetId]),
      before.links,
    );
    assert.ok(
      reopened
        .findSymbols({ module: "go" })
        .every((symbol) => symbol.module === "go"),
    );
    assert.deepEqual(
      reopened.files("rust").map((file) => file.path),
      ["src/lib.rs"],
    );
  } finally {
    reopened.close();
  }
});
