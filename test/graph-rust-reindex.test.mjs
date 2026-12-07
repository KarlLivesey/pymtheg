// SPDX-License-Identifier: MIT
// After an edit, the stored Rust graph changes the answers the edit changes
// and equals a cold index of the same tree.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import * as graphStore from "../dist/graph/store.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { assertScoped } from "./reindex-equality-harness.mjs";

const registry = languageRegistry([rust]);

function snapshot(store) {
  const rows = {
    files: graphStore.files(store),
    symbols: graphStore.findSymbols(store),
    links: graphStore.links(store),
  };
  for (const values of Object.values(rows))
    values.sort((a, b) => (a.id ?? a.path).localeCompare(b.id ?? b.path));
  return rows;
}

/**
 * Index `files`, then apply each edit in turn. After every edit the warm
 * store must equal a cold index; `check` sees the warm rows.
 */
async function edits(t, files, steps) {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-reindex-"));
  const warm = openSqliteGraphStore(":memory:", "reindex");
  t.after(async () => {
    graphStore.close(warm);
    await rm(root, { recursive: true, force: true });
  });
  const put = async (changes) => {
    for (const [path, text] of Object.entries(changes)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
  };
  const index = async (store) => {
    const r = await indexProject(
      root,
      registry,
      graphStore.graphStorage(store),
    );
    assert.deepEqual(
      [...r.errors, ...r.analysisErrors, ...r.resolutionErrors],
      [],
    );
    return snapshot(store);
  };
  await put(files);
  await index(warm);
  for (const [changes, check, route] of steps) {
    await put(changes);
    resetGraphWork();
    const rows = await index(warm);
    if (route === "scoped") assertScoped(JSON.stringify(changes));
    check(rows);
    const cold = openSqliteGraphStore(":memory:", "reindex");
    try {
      assert.deepEqual(await index(cold), rows);
    } finally {
      graphStore.close(cold);
    }
  }
}
const calls = (rows, name) =>
  rows.links.filter((l) => l.kind === "calls" && l.targetName === name);

test("a Cargo.lock change re-resolves the library version a link names", async (t) => {
  // The trait impl's method gets a derived link (moved with the facts below).
  const lib =
    '#[cfg(feature="x")]pub mod child;pub fn helper()->u32{11}pub fn run(_:tracing::Level)->u32{helper()}pub trait T{fn m(&self);}pub struct S;impl T for S{fn m(&self){}}';
  const lock = (version) =>
    `version=4\n[[package]]\nname="app"\nversion="0.0.0"\ndependencies=["tracing"]\n[[package]]\nname="tracing"\nversion="${version}"\nsource="registry+https://github.com/rust-lang/crates.io-index"\n`;
  const names = (version) => (rows) => {
    const [level] = rows.links.filter(
      (l) => l.kind === "types" && l.targetName === "tracing::Level",
    );
    assert.deepEqual(
      level.libraries?.map((l) => [l.unit, l.symbol, l.version]),
      [["tracing", "Level", version]],
    );
  };
  await edits(
    t,
    {
      "Cargo.toml":
        '[package]\nname="app"\nversion="0.0.0"\nedition="2024"\n[dependencies]\ntracing=">=0.1"\n',
      "Cargo.lock": lock("0.1.44"),
      "src/lib.rs": lib,
      "src/child.rs": '#![cfg(feature="x")] pub fn f(){}',
    },
    [
      [{ "Cargo.lock": lock("0.2.0") }, names("0.2.0")],
      [{ "Cargo.lock": lock("0.1.41") }, names("0.1.41")],
      // A child file's own gate does not leak into its parent's declaration.
      [{ "src/child.rs": '#![cfg(feature="y")] pub fn f(){}' }, () => {}],
      // A body edit and an added function change no other file's facts.
      [{ "src/lib.rs": lib.replace("{11}", "{12}") }, () => {}, "scoped"],
      [{ "src/lib.rs": lib + "pub fn added()->u32{1}" }, () => {}, "scoped"],
      // A comment moves every fact: the stored analysis and decisions stand.
      [
        { "src/lib.rs": "// moved\n" + lib + "pub fn added()->u32{1}" },
        () =>
          assert.equal(graphWork.counts["analyze.rust.scopedMovedFacts"], 1),
        "scoped",
      ],
    ],
  );
});

test("a captured import that shadows a derive helper changes the type link", async (t) => {
  const cases = JSON.parse(
    await readFile(
      new URL("./fixtures/graph-rust/recall-4.json", import.meta.url),
      "utf8",
    ),
  );
  const fixture = cases.find((c) => c.name === "helper item after derive");
  const lib = fixture.files["src/lib.rs"];
  const definite = (expected) => (rows) => {
    const links = rows.links.filter(
      (l) => l.kind === "types" && l.targetName === "crate::A",
    );
    assert.ok(links.length);
    for (const l of links) assert.equal(!!l.targetId, expected);
  };
  await edits(t, { ...fixture.files, ...fixture.manifests }, [
    [{ "src/lib.rs": "use pm::helper;" + lib }, definite(false)],
    [{ "src/lib.rs": lib }, definite(true)],
  ]);
});

test("a glob that starts or stops supplying println! changes the calls in it", async (t) => {
  const source = (binding) => `
#[macro_export]
macro_rules! replacement { ($($tokens:tt)*) => {{}} }
mod cycle { pub use super::*; }
use cycle::*;
mod imports { ${binding} }
use imports::*;
fn target() -> i32 { 1 }
pub fn check() { println!("{}", target()); }
`;
  const target = (resolution) => (rows) =>
    assert.equal(calls(rows, "target")[0]?.resolution, resolution);
  await edits(
    t,
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nedition = "2021"\n[lib]\npath = "lib.rs"\n',
      "lib.rs": source(""),
    },
    [
      [
        { "lib.rs": source("pub use crate::replacement as println;") },
        target("unresolved"),
      ],
      [
        { "lib.rs": source("pub use crate::missing as println;") },
        (rows) =>
          assert.ok(
            rows.links.some(
              (l) =>
                l.kind === "imports" &&
                l.targetName === "crate::missing" &&
                l.resolution === "unresolved",
            ),
          ),
      ],
      [{ "lib.rs": source("") }, target("resolved")],
    ],
  );
});

test("swapping cfg-gated imports through glob cycles moves the definite target", async (t) => {
  const source = (swapped) =>
    [
      ...[0, 1, 2].map(
        (i) => `mod a${i} { pub use super::*; pub fn f${i}() {} }`,
      ),
      ...[0, 1, 2].map((i) => `pub use a${i}::*;`),
      "mod left { pub fn target() {} }",
      "mod right { pub fn target() {} }",
      `#[cfg(feature = "flip")] use ${swapped ? "right" : "left"}::target as pick;`,
      `#[cfg(not(feature = "flip"))] use ${swapped ? "left" : "right"}::target as pick;`,
      '#[cfg(feature = "flip")] pub fn selected() { pick(); f0(); }',
    ].join("\n");
  const selected = (identity) => (rows) => {
    const symbols = new Map(rows.symbols.map((s) => [s.id, s]));
    const [pick] = calls(rows, "pick");
    assert.equal(symbols.get(pick.targetId)?.identity, identity);
  };
  await edits(
    t,
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nedition = "2021"\n[lib]\npath = "lib.rs"\n',
      "lib.rs": source(false),
    },
    [
      [{ "lib.rs": source(true) }, selected("right::target")],
      [{ "lib.rs": source(false) }, selected("left::target")],
    ],
  );
});
