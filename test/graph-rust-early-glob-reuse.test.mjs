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
import { rustDecisionOrder } from "../dist/graph/languages/rust/resolve.js";

const registry = new LanguageRegistry([rust]);
const snapshot = (store) => ({
  files: store.files(),
  symbols: store.findSymbols(),
  links: store.links(),
});

function source(swapped) {
  const modules = Array.from({ length: 5 }, (_, i) => i);
  return [
    ...modules.map((i) => `mod a${i} { pub use super::*; pub fn f${i}() {} }`),
    ...modules.map((i) => `pub use a${i}::*;`),
    'pub fn stock() { println!("stock"); missing(); f0(); }',
    `mod alternate {
  macro_rules! println { ($name:ident) => { fn $name() {} }; }
  pub fn run() { println!(created); created(); }
}`,
    "mod left { pub fn target() {} }",
    "mod right { pub fn target() {} }",
    `#[cfg(feature = "flip")] use ${swapped ? "right" : "left"}::target as pick;`,
    `#[cfg(not(feature = "flip"))] use ${swapped ? "left" : "right"}::target as pick;`,
    '#[cfg(feature = "flip")] pub fn selected() { pick(); }',
    "pub fn either() { pick(); }",
  ].join("\n");
}

async function readIndex(root, store) {
  const report = await indexProject(root, registry, store);
  assert.deepEqual(report.analysisErrors, []);
  assert.deepEqual(report.resolutionErrors, []);
  return snapshot(store);
}

function assertTargets(rows, selected) {
  const symbols = new Map(rows.symbols.map((s) => [s.id, s]));
  const from = (name) =>
    rows.links.find(
      (link) =>
        link.kind === "calls" &&
        link.targetName === "pick" &&
        symbols.get(link.sourceId)?.name === name,
    );
  assert.equal(symbols.get(from("selected")?.targetId)?.identity, selected);
  assert.deepEqual(
    from("either")
      ?.candidates.map((candidate) => symbols.get(candidate.id)?.identity)
      .sort(),
    ["left::target", "right::target"],
  );
  const print = rows.links.filter(
    (l) => l.kind === "macros" && l.targetName === "println",
  );
  assert.ok(
    print.some(
      (l) => l.resolution === "library" && l.libraries?.[0]?.unit === "std",
    ),
  );
  assert.ok(
    print.some(
      (l) =>
        l.resolution === "resolved" &&
        symbols.get(l.targetId)?.name === "println",
    ),
  );
  for (const name of ["missing", "created"])
    assert.ok(
      rows.links.some(
        (l) =>
          l.kind === "calls" &&
          l.targetName === name &&
          l.resolution === "unresolved",
      ),
    );
}

test("early Rust glob reuse preserves cycle, shadow and changed-guard decisions in both orders", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-early-globs-"));
  const incremental = new SqliteGraphStore(":memory:", "fixture");
  const cold = new SqliteGraphStore(":memory:", "fixture");
  const previousOrder = rustDecisionOrder.permute;
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname = "fixture"\nedition = "2021"\n[lib]\npath = "lib.rs"\n',
    );
    await writeFile(join(root, "lib.rs"), source(false));
    rustDecisionOrder.permute = undefined;
    const before = await readIndex(root, incremental);
    assertTargets(before, "left::target");
    rustDecisionOrder.permute = (count) =>
      Array.from({ length: count }, (_, i) => count - i - 1);
    assert.deepEqual(await readIndex(root, incremental), before);

    await writeFile(join(root, "lib.rs"), source(true));
    const edited = await readIndex(root, incremental);
    assertTargets(edited, "right::target");
    rustDecisionOrder.permute = undefined;
    assert.deepEqual(edited, await readIndex(root, cold));
  } finally {
    rustDecisionOrder.permute = previousOrder;
    incremental.close();
    cold.close();
    await rm(root, { recursive: true, force: true });
  }
});
