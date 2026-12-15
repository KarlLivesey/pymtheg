// SPDX-License-Identifier: MIT
// C-24: an inherent impl belongs to its type's own crate, and a glob
// re-export never makes an item more visible than it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import { rustDecisionOrder } from "../dist/graph/languages/rust/resolve.js";
import * as graphStore from "../dist/graph/store.js";

const crate = (name, deps = "") =>
  `[package]\nname="${name}"\nedition="2021"\nversion="0.1.0"\n${deps}`;

/** Indexes `files`; `reversed` runs the first decision loop backwards. */
async function index(files, reversed = false) {
  let permuted = 0;
  if (reversed)
    rustDecisionOrder.permute = (count) => {
      permuted++;
      return Array.from({ length: count }, (_, i) => count - 1 - i);
    };
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-c24-"));
  const store = openSqliteGraphStore(":memory:", "c24");
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(scratch, path)), { recursive: true });
      await writeFile(join(scratch, path), text);
    }
    await indexProject(
      scratch,
      languageRegistry([rust]),
      graphStore.graphStorage(store),
    );
    const symbols = new Map(
      graphStore.findSymbols(store).map((s) => [s.id, s]),
    );
    if (reversed) assert.ok(permuted, "the decision loop ran reversed");
    return { links: graphStore.links(store), symbols };
  } finally {
    rustDecisionOrder.permute = undefined;
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The one call `name` on the line holding `marker`, as a plain answer. */
function call(g, file, name, marker) {
  const ls = g.links.filter(
    (l) =>
      l.file === file &&
      l.kind === "calls" &&
      l.targetName === name &&
      lineOf(g, l) === marker,
  );
  assert.equal(ls.length, 1, `${file} ${name} ${marker}`);
  const l = ls[0];
  const where = (id) => {
    const s = g.symbols.get(id);
    return `${s.file}#${s.identity}`;
  };
  return {
    resolution: l.resolution,
    target: l.targetId ? where(l.targetId) : null,
    // Possible targets of a withheld link, kept as hints.
    possible: (l.data.targets ?? []).map(where).sort(),
  };
}
const sources = new Map();
const lineOf = (g, l) => {
  const text = sources.get(l.file);
  const start = text.lastIndexOf("\n", l.range.start) + 1;
  const end = text.indexOf("\n", l.range.start);
  return text
    .slice(start, end === -1 ? undefined : end)
    .match(/\/\/ (.*)$/)?.[1];
};

// Crate `b` holds an impl whose self type an opaque attribute macro makes
// (dioxus `packages/interpreter/src/unified_bindings.rs`: `impl Interpreter`
// beside `#[sledgehammer_bindgen::bindgen(module)] mod js`). Rust rejects an
// inherent impl outside its type's crate (E0116), so it cannot add `base` to
// crate `a`'s `Cursor`. A trait impl there is legal and stays a candidate.
const workspace = {
  "Cargo.toml": '[workspace]\nmembers = ["a", "b"]\nresolver = "2"\n',
  "b/Cargo.toml": crate("b", '[dependencies]\ngen = "1"\n'),
  "b/src/lib.rs": [
    "#[gen::bindgen(module)]",
    "mod js {}",
    "pub use js::*;",
    "impl Interpreter {",
    "    pub fn base(&self) -> u8 { 1 }",
    "}",
    "pub trait Ext { fn walk(&self) -> u8; }",
    "impl Ext for Interpreter {",
    "    fn walk(&self) -> u8 { 2 }",
    "}",
  ].join("\n"),
  "a/Cargo.toml": crate("a", '[dependencies]\nb = { path = "../b" }\n'),
  "a/src/lib.rs": [
    "use b::Ext;",
    "pub struct Cursor;",
    "impl Cursor {",
    "    pub fn base(&self) -> u8 { 0 }",
    "}",
    "pub struct Plain;",
    "pub fn f(c: &Cursor, p: &Plain) -> u8 {",
    "    c.base() // inherent in own crate",
    "        + p.walk() // trait impl elsewhere",
    "}",
  ].join("\n"),
};

test("an unplaced inherent impl in another crate cannot add a method to a checkout type", async () => {
  for (const [path, text] of Object.entries(workspace)) sources.set(path, text);
  const g = await index(workspace);
  assert.deepEqual(call(g, "a/src/lib.rs", "c.base", "inherent in own crate"), {
    resolution: "resolved",
    target: "a/src/lib.rs#impl Cursor::base",
    possible: [],
  });
  // The other crate's trait impl may be for `Plain`: it stays possible.
  assert.deepEqual(call(g, "a/src/lib.rs", "p.walk", "trait impl elsewhere"), {
    resolution: "unresolved",
    target: null,
    possible: ["b/src/lib.rs#impl Ext for Interpreter::walk"],
  });
});

test("the same unplaced inherent impl in the type's own crate keeps the call open", async () => {
  const files = {
    "Cargo.toml": crate("a", '[dependencies]\ngen = "1"\n'),
    "src/lib.rs": [
      "#[gen::bindgen(module)]",
      "mod js {}",
      "pub use js::*;",
      "impl Interpreter {",
      "    pub fn base(&self) -> u8 { 1 }",
      "    pub fn new(n: u8) -> Self { todo!() }",
      "    pub fn select(#[cfg(unix)] n: u8) -> Self { todo!() }",
      "    #[gen::rewrite] pub fn build(n: u8) -> Self { todo!() }",
      "}",
      "pub struct Cursor;",
      "impl Cursor {",
      "    pub fn base(&self) -> u8 { 0 }",
      "    pub fn new() -> Self { Cursor }",
      "    pub fn select() -> Self { Cursor }",
      "    pub fn build() -> Self { Cursor }",
      "}",
      "pub fn f(c: &Cursor) -> u8 {",
      "    Cursor::new(); // requires no arguments",
      "    Cursor::select(); // optional parameter",
      "    Cursor::build(); // opaque signature",
      "    c.base() // macro may name Cursor",
      "}",
    ].join("\n"),
  };
  for (const [path, text] of Object.entries(files)) sources.set(path, text);
  const g = await index(files);
  const base = call(g, "src/lib.rs", "c.base", "macro may name Cursor");
  assert.equal(base.resolution, "unresolved");
  assert.equal(base.target, null);
  assert.equal(
    call(g, "src/lib.rs", "Cursor::select", "optional parameter").resolution,
    "unresolved",
  );
  assert.equal(
    call(g, "src/lib.rs", "Cursor::build", "opaque signature").resolution,
    "unresolved",
  );
  assert.equal(
    call(g, "src/lib.rs", "Cursor::new", "requires no arguments").target,
    "src/lib.rs#impl Cursor::new",
  );
});

/** Every `types` link named `name` in `file` of a fixture: target or library. */
async function typeTargets(fixture, paths, file, name) {
  const directory = new URL(
    `fixtures/graph-rust-c24/${fixture}/`,
    import.meta.url,
  );
  const files = {};
  for (const path of ["Cargo.toml", ...paths])
    files[path] = await readFile(new URL(path, directory), "utf8");
  const g = await index(files);
  return g.links
    .filter(
      (l) => l.file === file && l.kind === "types" && l.targetName === name,
    )
    .map((l) =>
      l.targetId
        ? `${g.symbols.get(l.targetId).file}#${g.symbols.get(l.targetId).identity}`
        : l.libraries?.length
          ? `library ${l.libraries[0].unit}::${l.libraries[0].symbol}`
          : null,
    );
}

test("a glob re-export never makes an item more visible than it is", async () => {
  // Checked with `cargo check`: rustc imports a name through a glob only as
  // visible as the more restricted of the glob and the item.
  const std = "library std::result::Result";
  const alias = ["src/lib.rs"];
  assert.deepEqual(
    await typeTargets("glob-alias", alias, "src/lib.rs", "Result"),
    [std],
  );
  assert.deepEqual(
    await typeTargets("glob-alias", alias, "src/lib.rs", "Error"),
    ["src/lib.rs#api::error::Error", "src/lib.rs#api::error::Error"],
  );
  // `pub(super) use super::Real7 as String` behind `pub use child::*`.
  assert.deepEqual(
    await typeTargets("glob-use-as", alias, "src/lib.rs", "String"),
    ["library std::string::String"],
  );
  assert.deepEqual(
    await typeTargets("glob-use-as", alias, "src/lib.rs", "Real7"),
    ["src/lib.rs#outer::Real7"],
  );
  // Two globs in a chain, across three files.
  const chain = ["src/lib.rs", "src/store/mod.rs", "src/store/error.rs"];
  assert.deepEqual(
    await typeTargets("glob-chain", chain, "src/lib.rs", "Result"),
    [std],
  );
  assert.deepEqual(
    await typeTargets("glob-chain", chain, "src/lib.rs", "Error"),
    ["src/store/error.rs#Error"],
  );
  // A private `use` in the globbed child is still never glob-imported, and
  // the public item another glob supplies still resolves (rule 4).
  const retry = [
    "src/main.rs",
    "src/serve/mod.rs",
    "src/serve/runner.rs",
    "src/serve/server.rs",
  ];
  assert.deepEqual(
    await typeTargets("glob-retry", retry, "src/serve/server.rs", "AppServer"),
    ["src/serve/runner.rs#AppServer", "src/serve/runner.rs#AppServer"],
  );
  // An import is resolved without its own binding, but a caller's remaining
  // path may follow it again (checked with `cargo check`): `again` is
  // `crate`, so `again::again::target` is the root's `target`, whatever a
  // glob supplies and in either decision order.
  const lib = (fallback) =>
    [
      "pub use crate as again;",
      ...(fallback
        ? [
            "pub mod fallback { pub mod again { pub fn target() -> bool { true } } }",
            "pub use fallback::*;",
          ]
        : []),
      "pub fn target() -> u32 { 1 }",
      "pub fn run() -> u32 { again::again::target() }",
    ].join("\n");
  const place = {
    "src/lib.rs": "pub mod place; pub fn target() -> u32 { 1 }",
    "src/place.rs": [
      "pub use crate as again;",
      "pub fn run() -> u32 { again::place::again::target() + crate::place::again::target() }",
    ].join("\n"),
  };
  const cases = [
    [{ "src/lib.rs": lib(true) }, "again::again::target"],
    [{ "src/lib.rs": lib(false) }, "again::again::target"],
    [place, "again::place::again::target"],
    [place, "crate::place::again::target"],
  ];
  for (const [sources, name] of cases) {
    const files = { "Cargo.toml": crate("app"), ...sources };
    const runs = [await index(files), await index(files, true)];
    for (const g of runs) {
      const targets = g.links
        .filter((l) => l.kind === "calls" && l.targetName === name)
        .map((l) => l.targetId && g.symbols.get(l.targetId))
        .map((s) => s && `${s.file}#${s.identity}`);
      assert.deepEqual(targets, ["src/lib.rs#target"], name);
    }
    const rows = runs.map((g) =>
      [...g.links].sort((a, b) => a.id.localeCompare(b.id)),
    );
    assert.deepEqual(
      rows[1],
      rows[0],
      `${name}: the same rows in either order`,
    );
  }
});
