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
import rust from "../dist/graph/languages/rust/index.js";
import {
  LookupMemo,
  LookupTrace,
  lookupDepth,
} from "../dist/graph/languages/rust/lookup-memo.js";

test("Rust memo keeps 16 trace-checked variants and evicts the oldest", () => {
  const memo = new LookupMemo();
  const expansions = new Map([
    ["import", [2]],
    ["cut", [2]],
  ]);
  const seen = (i) => new Set([`ancestor-${i}`]);
  const lookup = (i, guards = seen(i), suffixes = expansions) =>
    memo.get("glob", guards, suffixes)?.result;
  function store(i) {
    const trace = new LookupTrace();
    trace.required.add(`ancestor-${i}`);
    trace.excluded.add("conflict");
    trace.requireSuffix("import", 2);
    trace.requireShorterSuffix("cut", 3);
    trace.depth = 2;
    memo.set("glob", { trace, result: i, cut: true });
  }
  for (let i = 0; i < 16; i++) store(i);
  for (let i = 0; i < 16; i++) assert.equal(lookup(i), i);
  assert.equal(lookup(15, seen(0)), 0);
  assert.equal(lookup(15, new Set(["ancestor-15", "conflict"])), undefined);
  assert.equal(lookup(15, seen(15), new Map([["cut", [3]]])), undefined);
  assert.equal(
    lookup(15, seen(15), new Map([...expansions, ["import", [1]]])),
    undefined,
  );
  const depth = seen(15);
  for (let i = 0; i < lookupDepth - 1; i++) depth.add(`other-${i}`);
  assert.equal(lookup(15, depth), undefined);
  store(16);
  assert.equal(lookup(0), undefined);
  assert.equal(lookup(1), 1);
  assert.equal(lookup(16), 16);
  memo.clear();
  assert.equal(lookup(16), undefined);
});

const registry = new LanguageRegistry([rust]);

test("Rust standard macro keeps its source proof until a glob can supply the name", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-standard-provider-"));
  const lib = join(root, "lib.rs");
  const store = new SqliteGraphStore(":memory:", "standard-provider");
  const snapshot = async (graph) => {
    const report = await indexProject(root, registry, graph);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    return {
      files: graph.files(),
      symbols: graph.findSymbols(),
      links: graph.links(),
    };
  };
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
  const targetCall = ({ links }) =>
    links.find((link) => link.kind === "calls" && link.targetName === "target");
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname = "fixture"\nedition = "2021"\n[lib]\npath = "lib.rs"\n',
    );
    await writeFile(lib, source(""));
    const absent = await snapshot(store);
    assert.equal(targetCall(absent)?.resolution, "resolved");

    await writeFile(lib, source("pub use crate::replacement as println;"));
    const provided = await snapshot(store);
    assert.equal(targetCall(provided)?.resolution, "unresolved");
    assert.ok(
      provided.links.some(
        (link) =>
          link.kind === "macros" &&
          link.targetName === "println" &&
          link.resolution === "resolved",
      ),
    );
    assert.deepEqual(await snapshot(store), provided);

    await writeFile(lib, source("pub use crate::missing as println;"));
    const unknown = await snapshot(store);
    assert.ok(
      unknown.links.some(
        (link) =>
          link.kind === "imports" &&
          link.targetName === "crate::missing" &&
          link.resolution === "unresolved",
      ),
    );

    await writeFile(lib, source(""));
    const restored = await snapshot(store);
    const cold = new SqliteGraphStore(":memory:", "standard-provider");
    try {
      assert.deepEqual(restored, await snapshot(cold));
      assert.deepEqual(restored.links, absent.links);
    } finally {
      cold.close();
    }
  } finally {
    store.close();
    await rm(root, { force: true, recursive: true });
  }
});
