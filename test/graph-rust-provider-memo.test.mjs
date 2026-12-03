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
  lookupTraceLimit,
} from "../dist/graph/languages/rust/lookup-memo.js";
import { graphWork } from "../dist/graph/work.js";

test("Rust memo keeps 32 trace-checked variants and evicts the oldest", () => {
  const capacity = 32;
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
  for (let i = 0; i < capacity; i++) store(i);
  for (let i = 0; i < capacity; i++) assert.equal(lookup(i), i);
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
  store(capacity);
  assert.equal(lookup(0), undefined);
  assert.equal(lookup(1), 1);
  assert.equal(lookup(capacity), capacity);
  memo.clear();
  assert.equal(lookup(capacity), undefined);
});

test("Rust lookup traces stay reusable up to the trace limit", () => {
  // A parent absorbs each child's tests; one past the limit stops reuse.
  const child = (from, count) => {
    const trace = new LookupTrace();
    for (let i = from; i < from + count; i++) trace.excluded.add(`guard-${i}`);
    return trace;
  };
  const parent = new LookupTrace();
  parent.required.add("ancestor");
  parent.absorb(child(0, lookupTraceLimit - 1));
  assert.equal(parent.valid, true);
  assert.equal(parent.fits(), true);
  const memo = new LookupMemo();
  memo.set("key", { trace: parent, result: "kept", cut: true });
  const expansions = new Map();
  assert.equal(
    memo.get("key", new Set(["ancestor"]), expansions)?.result,
    "kept",
  );
  assert.equal(
    memo.get("key", new Set(["ancestor", "guard-7"]), expansions),
    undefined,
  );
  parent.absorb(child(lookupTraceLimit, 1));
  assert.equal(parent.valid, false);
  assert.equal(parent.fits(), false);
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

test("Rust contextual imports record the height of a complete child", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-contextual-depth-"));
  const store = new SqliteGraphStore(":memory:", "contextual-depth");
  const { get, set, clear } = LookupMemo.prototype;
  const events = [];
  const generation = new WeakMap();
  const isContextualTypeLookup = (key) => {
    if (!key.startsWith("[")) return false;
    const [guard] = JSON.parse(key);
    const lookup = JSON.parse(guard);
    return lookup[7] === "importType" && lookup[1] === null;
  };
  LookupMemo.prototype.set = function (key, entry) {
    if (isContextualTypeLookup(key))
      events.push({
        event: "store",
        memo: this,
        epoch: generation.get(this),
        key,
        entry,
      });
    return set.call(this, key, entry);
  };
  LookupMemo.prototype.get = function (key, seen, expansions) {
    const entry = get.call(this, key, seen, expansions);
    if (isContextualTypeLookup(key))
      events.push({
        event: "lookup",
        memo: this,
        epoch: generation.get(this),
        key,
        depth: seen.size,
        entry,
      });
    return entry;
  };
  LookupMemo.prototype.clear = function () {
    generation.set(this, (generation.get(this) ?? 0) + 1);
    return clear.call(this);
  };
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname = "fixture"\nedition = "2021"\n[lib]\npath = "lib.rs"\n',
    );
    const modules = Array.from(
      { length: lookupDepth - 1 },
      (_, i) => `Layer${i}`,
    );
    await writeFile(
      join(root, "lib.rs"),
      [
        ...modules.map((name) => `pub mod ${name} {`),
        "pub struct Leaf;",
        "}".repeat(modules.length),
        `#[cfg(feature = "optional")] pub use ${modules.join("::")}::Leaf as Pivot;`,
        "pub use Pivot as First;",
        "pub use Pivot as Next;",
        "pub use crate::Pivot as Deeper;",
      ].join("\n"),
    );
    const previousCuts = graphWork.counts["analyze.rust.lookupCuts"] ?? 0;
    const report = await indexProject(root, registry, store);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    const stored = events.filter(
      ({ event, entry }) =>
        event === "store" &&
        !entry.result.complete &&
        entry.result.symbols.some(({ name }) => name === "Leaf"),
    );
    assert.ok(
      stored.length > 0,
      "the conditional import must store a contextual entry",
    );
    const shallow = events.find(
      ({ event, entry, depth }) =>
        event === "lookup" &&
        entry &&
        depth === 0 &&
        stored.some((e) => e.entry === entry),
    );
    assert.ok(shallow, "a shallow lookup must reuse a real recorded entry");
    assert.equal(shallow.entry.trace.depth, lookupDepth);
    assert.ok(
      events
        .slice(events.indexOf(shallow) + 1)
        .some(
          (e) =>
            e.event === "lookup" &&
            e.memo === shallow.memo &&
            e.epoch === shallow.epoch &&
            e.key === shallow.key &&
            e.depth === 1 &&
            !e.entry,
        ),
      "a deeper lookup must refuse the same contextual entry",
    );
    // This fixture has no import cycles. The qualified lookup adds one
    // frame and must exercise the resolver's depth cut on a fresh descent.
    assert.ok(graphWork.counts["analyze.rust.lookupCuts"] > previousCuts);
  } finally {
    LookupMemo.prototype.get = get;
    LookupMemo.prototype.set = set;
    LookupMemo.prototype.clear = clear;
    store.close();
    await rm(root, { force: true, recursive: true });
  }
});
