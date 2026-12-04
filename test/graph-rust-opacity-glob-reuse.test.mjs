// SPDX-License-Identifier: MIT
// Opacity lookups reuse traced answers only while the facts they read stay
// fixed: each attribute or standard macro decision starts afresh after the
// previous one may have made a scope opaque.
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

// Five modules glob each other through the crate root, two of them only
// under a feature, so every lookup below meets cycle cuts and conditions.
function source(generated) {
  const modules = Array.from({ length: 5 }, (_, i) => i);
  return [
    ...modules.map(
      (i) =>
        `${i % 2 ? '#[cfg(feature = "x")] ' : ""}mod a${i} { pub use super::*; pub fn f${i}() {} }`,
    ),
    ...modules.map(
      (i) => `${i % 2 ? '#[cfg(feature = "x")] ' : ""}pub use a${i}::*;`,
    ),
    `mod one {
  use crate::*;
  ${generated ? "#[gen::make]" : ""}
  pub struct Seed;
}`,
    `mod two {
  use crate::one::*;
  use crate::*;
  #[test]
  fn checked() {}
  pub fn call() { f0(); made(); }
}`,
    `mod alternate {
  use crate::*;
  macro_rules! println { ($name:ident) => { fn $name() {} }; }
  pub fn run() { println!(created); created(); f2(); }
}`,
    'pub fn stock() { println!("stock"); f4(); }',
  ].join("\n");
}

async function readIndex(root, store) {
  const report = await indexProject(root, registry, store);
  assert.deepEqual(report.analysisErrors, []);
  assert.deepEqual(report.resolutionErrors, []);
  return snapshot(store);
}

function call(rows, name) {
  const found = rows.links.filter(
    (l) => l.kind === "calls" && l.targetName === name,
  );
  assert.equal(found.length, 1, name);
  return [found[0].resolution, found[0].data.uncertainty ?? null];
}

// The attribute in `one` makes it opaque before `two`'s glob of it is read.
function assertDecisions(rows, generated) {
  for (const name of ["f0", "f2", "f4"])
    assert.deepEqual(call(rows, name), ["resolved", null]);
  assert.deepEqual(call(rows, "created"), [
    "unresolved",
    "lexical-binding-unverified",
  ]);
  assert.deepEqual(call(rows, "made"), [
    "unresolved",
    generated ? "opaque-item-may-shadow-name" : "name-binding-unverified",
  ]);
}

test("opacity lookups reuse traces without crossing a fact change, in both orders", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-opacity-globs-"));
  const incremental = new SqliteGraphStore(":memory:", "fixture");
  const cold = new SqliteGraphStore(":memory:", "fixture");
  const previousOrder = rustDecisionOrder.permute;
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname = "fixture"\nedition = "2021"\n[lib]\npath = "lib.rs"\n[dependencies]\ngen = "1"\n[features]\nx = []\n',
    );
    await writeFile(join(root, "lib.rs"), source(false));
    rustDecisionOrder.permute = undefined;
    const before = await readIndex(root, incremental);
    assertDecisions(before, false);
    rustDecisionOrder.permute = (count) =>
      Array.from({ length: count }, (_, i) => count - i - 1);
    assert.deepEqual(await readIndex(root, incremental), before);

    await writeFile(join(root, "lib.rs"), source(true));
    const edited = await readIndex(root, incremental);
    assertDecisions(edited, true);
    rustDecisionOrder.permute = undefined;
    assert.deepEqual(edited, await readIndex(root, cold));
  } finally {
    rustDecisionOrder.permute = previousOrder;
    incremental.close();
    cold.close();
    await rm(root, { recursive: true, force: true });
  }
});
