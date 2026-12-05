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
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import * as graphStore from "../dist/graph/store.js";

const registry = new LanguageRegistry([rust]);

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
  for (const [changes, check] of steps) {
    await put(changes);
    const rows = await index(warm);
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

test("a Cargo.lock change re-resolves the names an external macro may define", async (t) => {
  // Only a registry release's macro may be assumed to define only its input.
  const lock = (source) =>
    `version=4\n[[package]]\nname="app"\nversion="0.0.0"\ndependencies=["tracing"]\n[[package]]\nname="tracing"\nversion="0.1.44"\n${source}`;
  const registry =
    'source="registry+https://github.com/rust-lang/crates.io-index"\n';
  const assumes = (expected) => (rows) => {
    const [helper] = calls(rows, "helper");
    assert.equal(!!helper.targetId, !!expected.length);
    assert.deepEqual(helper.data.assumes ?? [], expected);
  };
  await edits(
    t,
    {
      "Cargo.toml":
        '[package]\nname="app"\nversion="0.0.0"\nedition="2024"\n[dependencies]\ntracing=">=0.1"\n',
      "Cargo.lock": lock(registry),
      "src/lib.rs":
        '#[cfg(feature="x")]pub mod child;pub fn helper()->u32{11}pub fn run()->u32{let value=1;tracing::info!("{}",value);helper()}',
      "src/child.rs": '#![cfg(feature="x")] pub fn f(){}',
    },
    [
      [{ "Cargo.lock": lock("") }, assumes([])],
      [{ "Cargo.lock": lock(registry) }, assumes(["rust-external-macro-name"])],
      // A child file's own gate does not leak into its parent's declaration.
      [{ "src/child.rs": '#![cfg(feature="y")] pub fn f(){}' }, () => {}],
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
