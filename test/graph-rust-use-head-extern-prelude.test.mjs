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
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import * as graphStore from "../dist/graph/store.js";

const crate = (name, deps = "") =>
  `[package]\nname = "${name}"\nedition = "2021"\nversion = "0.1.0"\n${deps}`;

const files = {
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

async function index(project = files) {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-use-head-"));
  const store = openSqliteGraphStore(":memory:", "use-head");
  try {
    for (const [path, text] of Object.entries(project)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const report = await indexProject(
      root,
      new LanguageRegistry([rust]),
      graphStore.graphStorage(store),
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    const symbols = new Map(
      graphStore.findSymbols(store).map((s) => [s.id, s]),
    );
    return { failed: report.failed, links: graphStore.links(store), symbols };
  } finally {
    graphStore.close(store);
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
  const graph = await index();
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

// A glob whose module cannot be read could supply any name, so the use-head
// rule (which rests on E0659 for readable code) must not turn `dep::f` into a
// definite link there: directly, through a readable module's glob, or from a
// failed file in a checkout crate the glob reaches. `fn broken( {` is never
// Rust.
const broken = "pub fn broken( {\n";
const member = (name, deps) => crate(name, `[dependencies]\n${deps}`);
const unreadable = {
  "Cargo.toml":
    '[workspace]\nmembers = ["dep", "direct", "deep", "outside", "lower", "clean"]\nresolver = "2"\n',
  "dep/Cargo.toml": crate("dep"),
  "dep/src/lib.rs": "pub fn f() {}\n",
  "direct/Cargo.toml": member("direct", 'dep = { path = "../dep" }\n'),
  "direct/src/lib.rs": "mod platform;\nuse platform::*;\npub use dep::f;\n",
  "direct/src/platform.rs": broken,
  "deep/Cargo.toml": member("deep", 'dep = { path = "../dep" }\n'),
  "deep/src/lib.rs":
    "mod outer;\nmod platform;\nuse outer::*;\npub use dep::f;\n",
  "deep/src/outer.rs": "pub use crate::platform::*;\n",
  "deep/src/platform.rs": broken,
  "lower/Cargo.toml": crate("lower"),
  "lower/src/lib.rs": "mod platform;\npub use platform::*;\n",
  "lower/src/platform.rs": broken,
  "outside/Cargo.toml": member(
    "outside",
    'dep = { path = "../dep" }\nlower = { path = "../lower" }\n',
  ),
  "outside/src/lib.rs": "use lower::*;\npub use dep::f;\n",
  "clean/Cargo.toml": member("clean", 'dep = { path = "../dep" }\n'),
  "clean/src/lib.rs": "mod platform;\nuse platform::*;\npub use dep::f;\n",
  "clean/src/platform.rs": "pub fn g() {}\n",
};

function imported(graph, file) {
  const found = graph.links.filter(
    (l) => l.kind === "imports" && l.file === file && l.targetName === "dep::f",
  );
  assert.equal(found.length, 1, file);
  const target = graph.symbols.get(found[0].targetId);
  return [
    found[0].resolution,
    target ? `${target.file}#${target.identity}` : null,
  ];
}

test("a use head is not taken from the extern prelude past an unreadable glob", async () => {
  const graph = await index(unreadable);
  assert.deepEqual(graph.failed, [
    "deep/src/platform.rs",
    "direct/src/platform.rs",
    "lower/src/platform.rs",
  ]);
  for (const file of [
    "direct/src/lib.rs",
    "deep/src/lib.rs",
    "outside/src/lib.rs",
  ])
    assert.deepEqual(imported(graph, file), ["unresolved", null], file);
  // The same shape with a readable glob still names the dependency.
  assert.deepEqual(imported(graph, "clean/src/lib.rs"), [
    "resolved",
    "dep/src/lib.rs#f",
  ]);
});
