// SPDX-License-Identifier: MIT
// During import resolution rustc rejects a glob-supplied name that competes
// with a different extern-prelude crate (E0659), so the head of a `use` path
// naming a proven dependency comes from the extern prelude. Expression paths
// have no such rule: there a glob still shadows the crate.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";

const crate = (name, deps = "") =>
  `[package]\nname = "${name}"\nedition = "2021"\nversion = "0.1.0"\n${deps}`;

const cycleFiles = {
  "Cargo.toml": '[workspace]\nmembers = ["app", "dep"]\nresolver = "2"\n',
  "dep/Cargo.toml": crate("dep"),
  "dep/src/lib.rs": "pub mod prelude {\n    pub fn helper() {}\n}\n",
  "app/Cargo.toml": crate(
    "app",
    '[dependencies]\ndep = { path = "../dep" }\n[features]\nx = []\n',
  ),
  // The prelude and frame modules glob each other, as Polars' lazy crate
  // does, and frame globs a dependency's prelude.
  "app/src/lib.rs": `pub mod prelude {
    pub use crate::frame::*;
    pub use crate::scan::*;
}
mod scan {
    pub mod gated {
        pub fn gated_fn() {}
    }
}
pub mod frame {
    use crate::prelude::*;
    pub use dep::prelude::*;
    pub fn run() {
        helper();
    }
}
mod shadow {
    mod inner {
        pub mod dep {
            pub fn local_only() {}
        }
    }
    use inner::*;
    pub fn expr() {
        dep::local_only();
    }
}
`,
};

async function index(files) {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-use-head-"));
  const store = new SqliteGraphStore(":memory:", "use-head");
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const report = await indexProject(
      root,
      new LanguageRegistry([rust]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);

    const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
    const failed = store.failedFiles().map((f) => f.path);
    return { links: store.links(), symbols, failed };
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

function call(graph, name) {
  const found = graph.links.filter(
    (l) => l.kind === "calls" && l.targetName === name,
  );
  assert.equal(found.length, 1, name);
  const target = graph.symbols.get(found[0].targetId);
  return [found[0].resolution, target && `${target.file}#${target.identity}`];
}

test("a use path names a dependency crate even where module globs cycle", async () => {
  const graph = await index(cycleFiles);
  assert.deepEqual(call(graph, "helper"), [
    "resolved",
    "dep/src/lib.rs#prelude::helper",
  ]);
  // An expression path still takes the glob-supplied module.
  assert.deepEqual(call(graph, "dep::local_only"), [
    "resolved",
    "app/src/lib.rs#shadow::inner::dep::local_only",
  ]);
});

// A glob module that could not be read may define the head itself, so a
// proven dependency crate no longer settles the `use` head over it.
const exportsFiles = (exportsText) => ({
  "Cargo.toml": '[workspace]\nmembers = ["app", "dep"]\nresolver = "2"\n',
  "dep/Cargo.toml": crate("dep"),
  "dep/src/lib.rs": "pub fn helper() {}\n",
  "app/Cargo.toml": crate("app", '[dependencies]\ndep = { path = "../dep" }\n'),
  "app/src/lib.rs": `mod exports;
use exports::*;
use dep::helper;
pub fn run() {
    helper();
}
`,
  "app/src/exports.rs": exportsText,
});

test("a use head naming a dependency stays unproved behind an unreadable glob", async () => {
  const failed = await index(exportsFiles("pub fn broken( {\n"));
  assert.deepEqual(failed.failed, ["app/src/exports.rs"]);
  assert.deepEqual(call(failed, "helper"), ["unresolved", undefined]);
  // The same glob read cleanly cannot compete with the dependency crate.
  const readable = await index(exportsFiles("pub fn unrelated() {}\n"));
  assert.deepEqual(readable.failed, []);
  assert.deepEqual(call(readable, "helper"), [
    "resolved",
    "dep/src/lib.rs#helper",
  ]);
});
