// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  earlyLookupTraceLimit,
  lookupDepth,
  lookupInvalidationWindow,
  lookupTraceLimit,
} from "../dist/graph/languages/rust/lookup-memo.js";
import { graphWork } from "../dist/graph/work.js";

test("Rust memo keeps a key's trace-checked variants and evicts the oldest", () => {
  const capacity = 32;
  const memo = new LookupMemo({
    keys: 4,
    variants: 4 * capacity,
    keyVariants: capacity,
  });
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

test("ancestor groups skip impossible variants and preserve memo order and refreshes", () => {
  const memo = new LookupMemo({ keys: 2, variants: 64, keyVariants: 32 });
  const expansions = new Map();
  const checked = [];
  function store(result, ancestor, excluded) {
    class ObservedTrace extends LookupTrace {
      matches(...args) {
        checked.push(result);
        return super.matches(...args);
      }
    }
    const trace = new ObservedTrace();
    if (ancestor) trace.required.add(ancestor);
    if (excluded) trace.excluded.add(excluded);
    memo.set("glob", { result, trace, cut: true });
  }
  store(0, "a", "excluded");
  store(1, "b");
  store(2, "a");
  for (let i = 3; i < 32; i++) store(i, `missing-${i}`);
  const seen = new Set(["a", "b", "excluded"]);
  const read = (ancestors) => memo.get("glob", ancestors, expansions)?.result;
  assert.equal(read(seen), 1, "the oldest matching variant wins across groups");
  checked.length = 0;
  assert.equal(read(new Set(["missing-31"])), 31);
  assert.deepEqual(checked, [31]);
  store(32, undefined);
  assert.equal(read(new Set(["a"])), 2, "the evicted variant is unavailable");
  assert.equal(read(new Set()), 32, "an empty requirement can always match");

  memo.invalidate("unrelated");
  assert.equal(read(new Set()), 32, "the scan refreshes earlier misses");
  for (let i = 0; i < lookupInvalidationWindow; i++)
    memo.invalidate(`other-${i}`);
  assert.equal(read(seen), 1);
  memo.invalidate("b");
  assert.equal(read(seen), undefined, "the remaining histories have expired");
});

test("Rust memo variants share one budget and evict the oldest other key", () => {
  const memo = new LookupMemo({ keys: 8, variants: 6, keyVariants: 4 });
  const seen = new Set();
  const expansions = new Map();
  const store = (key, result) => {
    const trace = new LookupTrace();
    trace.required.add(`${key}-${result}`);
    memo.set(key, { trace, result, cut: true });
  };
  const lookup = (key, result) =>
    memo.get(key, new Set([`${key}-${result}`]), expansions)?.result;
  // One key may hold more than an even share of the budget.
  for (let i = 0; i < 4; i++) store("cycle", i);
  store("other", 0);
  store("late", 0);
  for (let i = 0; i < 4; i++) assert.equal(lookup("cycle", i), i);
  assert.equal(lookup("other", 0), 0);
  // Over budget, the earliest key goes; the key being written is kept.
  store("late", 1);
  assert.equal(lookup("cycle", 0), undefined);
  assert.equal(lookup("other", 0), 0);
  assert.equal(lookup("late", 0), 0);
  assert.equal(lookup("late", 1), 1);
  store("only", 0);
  store("late", 2);
  store("late", 3);
  store("late", 4);
  assert.equal(lookup("late", 0), undefined, "a key keeps its newest variants");
  assert.equal(lookup("late", 4), 4);
  assert.equal(memo.get("cycle", seen, expansions), undefined);
  memo.clear();
  for (let i = 0; i < 4; i++) store("fresh", i);
  store("retain", 0);
  assert.equal(lookup("fresh", 0), 0, "clear returns the full budget");
  assert.equal(lookup("retain", 0), 0);
});

test("Rust memo invalidates lookups that read a changed guard", () => {
  const memo = new LookupMemo();
  const related = new LookupTrace();
  related.required.add("ancestor");
  related.excluded.add("own-guard");
  const parent = new LookupTrace();
  parent.absorb(related);
  memo.set("child", { trace: related, result: "child", cut: true });
  memo.set("parent", { trace: parent, result: "parent", cut: true });
  memo.set("independent", {
    trace: new LookupTrace(),
    result: "independent",
    cut: false,
  });

  const get = (key) => memo.get(key, new Set(["ancestor"]), new Map())?.result;
  memo.invalidate("unrelated-guard");
  assert.equal(get("child"), "child");
  assert.equal(get("parent"), "parent");
  memo.invalidate("own-guard");
  assert.equal(get("child"), undefined);
  assert.equal(get("parent"), undefined);
  assert.equal(get("independent"), "independent");

  memo.set("after-change", { trace: related, result: "fresh", cut: true });
  assert.equal(get("after-change"), "fresh");
  memo.invalidate("ancestor");
  assert.equal(get("after-change"), undefined);
  for (let i = 0; i < lookupInvalidationWindow; i++)
    memo.invalidate(`other-${i}`);
  assert.equal(
    get("independent"),
    undefined,
    "its revision fell out of history",
  );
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

  const early = new LookupTrace(earlyLookupTraceLimit);
  early.absorb(child(0, lookupTraceLimit + 1));
  assert.equal(early.fits(), true);
  memo.set("early", { trace: early, result: "kept", cut: true });
  assert.equal(memo.get("early", new Set(), expansions)?.result, "kept");
  assert.equal(
    memo.get("early", new Set([`guard-${lookupTraceLimit}`]), expansions),
    undefined,
  );
});

const registry = new LanguageRegistry([rust]);

test("Rust lookups through a module's mutually dependent globs reuse cycle variants", async () => {
  // Each glob path may be named by another glob, so the eight glob lookups
  // form one cycle and each stores up to 2^7 cut-ancestor variants. A fixed
  // share of 32 per key made analysis count 1,006,100 cuts here.
  const root = await mkdtemp(join(tmpdir(), "pym-rust-glob-cycle-"));
  const crates = Array.from({ length: 8 }, (_, i) => `dep${i}`);
  const store = new SqliteGraphStore(":memory:", "glob-cycle");
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      [
        "[package]",
        'name = "fixture"',
        'version = "0.1.0"',
        'edition = "2021"',
        "[lib]",
        'path = "lib.rs"',
        "[dependencies]",
        ...crates.map((name) => `${name} = "1"`),
      ].join("\n"),
    );
    await writeFile(
      join(root, "lib.rs"),
      [
        ...crates.map((name) => `use ${name}::*;`),
        "pub fn run() {",
        ...Array.from({ length: 20 }, (_, i) => `    let _ = Item${i}::new();`),
        "}",
      ].join("\n"),
    );
    const cuts = () => [
      graphWork.counts["analyze.rust.lookupCuts"] ?? 0,
      graphWork.counts["resolve.rust.lookupCuts"] ?? 0,
    ];
    const before = cuts();
    const report = await indexProject(root, registry, store);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    const [analysis, resolution] = cuts().map((after, i) => after - before[i]);
    assert.ok(analysis > 0 && analysis < 20_000, `analysis cuts ${analysis}`);
    assert.ok(
      resolution > 0 && resolution < 40_000,
      `resolution cuts ${resolution}`,
    );
  } finally {
    store.close();
    await rm(root, { force: true, recursive: true });
  }
});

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

test("Rust standard macro lookup skips a private import in another crate", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-private-macro-import-"));
  const deps = Array.from({ length: 5 }, (_, i) => `external${i}`);
  async function index(binding) {
    await writeFile(
      join(root, "dep/lib.rs"),
      `#[macro_export]
macro_rules! replacement { ($($tokens:tt)*) => {{}} }
${binding}
`,
    );
    const store = new SqliteGraphStore(":memory:", "private-macro-import");
    const cuts = () => graphWork.counts["analyze.rust.lookupCuts"] ?? 0;
    try {
      const before = cuts();
      const report = await indexProject(root, registry, store);
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.resolutionErrors, []);
      return {
        cuts: cuts() - before,
        links: store.links().filter((link) => link.file === "lib.rs"),
      };
    } finally {
      store.close();
    }
  }
  try {
    await mkdir(join(root, "dep"));
    await writeFile(
      join(root, "Cargo.toml"),
      [
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"',
        '[lib]\npath = "lib.rs"',
        '[dependencies]\ndep = { path = "dep" }',
        ...deps.map((name) => `${name} = "1"`),
      ].join("\n"),
    );
    await writeFile(
      join(root, "dep/Cargo.toml"),
      '[package]\nname = "dep"\nversion = "0.1.0"\nedition = "2021"\n[lib]\npath = "lib.rs"\n',
    );
    await writeFile(
      join(root, "lib.rs"),
      [
        "use dep::*;",
        ...deps.map((name) => `use ${name}::*;`),
        "fn target() -> u8 { 1 }",
        'pub fn run() { println!("{}", target()); }',
      ].join("\n"),
    );
    const absent = await index("");
    const hidden = await index("use crate::replacement as println;");
    const exposed = await index("pub use crate::replacement as println;");
    const call = (result) =>
      result.links.find(
        (link) => link.kind === "calls" && link.targetName === "target",
      );
    assert.equal(call(absent)?.resolution, "resolved");
    assert.deepEqual(hidden.links, absent.links);
    assert.ok(
      hidden.cuts <= absent.cuts + 10,
      `${hidden.cuts} vs ${absent.cuts} cuts`,
    );
    assert.equal(call(exposed)?.resolution, "unresolved");
  } finally {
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
