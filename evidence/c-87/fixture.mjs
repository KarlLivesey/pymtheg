// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function load(dist) {
  const read = (name) => import(pathToFileURL(resolve(dist, name)));
  const core = await read("graph/index.js");
  const { default: rust } = await read("graph/languages/rust/index.js");
  const { rustDecisionOrder } = await read("graph/languages/rust/resolve.js");
  return { core, rust, rustDecisionOrder };
}
const [pristine, instrumented, root] = process.argv.slice(2);
const original = await load(pristine);
const observed = await load(instrumented);
await mkdir(root, { recursive: true });
await writeFile(
  join(root, "Cargo.toml"),
  `[package]
name = "fixture"
edition = "2021"
[lib]
path = "lib.rs"
`,
);

function source(n, reversed, shadow) {
  const order = Array.from({ length: n }, (_, i) => i);
  if (reversed) order.reverse();
  return [
    ...order.map((i) => `mod a${i} { pub use super::*; pub fn f${i}() {} }`),
    ...order.map((i) => `pub use a${i}::*;`),
    `pub fn stock() { println!("stock"); unknown(); f0(); }`,
    shadow
      ? `mod alternate {
  macro_rules! println { ($name:ident) => { fn $name() {} }; }
  pub fn alternate() { println!(created); created(); }
}`
      : `mod alternate {
  pub fn alternate() { println!("alternate"); super::f0(); }
}`,
  ].join("\n");
}

const snapshot = (store) => ({
  files: store.files(),
  symbols: store.findSymbols(),
  links: store.links(),
});
async function run(build, mode, reversed, text) {
  process.env.C87_MODE = mode;
  globalThis.__c87 = [];
  build.rustDecisionOrder.permute = reversed
    ? (count) => Array.from({ length: count }, (_, i) => count - 1 - i)
    : undefined;
  await writeFile(join(root, "lib.rs"), text);
  const store = new build.core.SqliteGraphStore(":memory:", "fixture");
  try {
    const registry = new build.core.LanguageRegistry([build.rust]);
    const report = await build.core.indexProject(root, registry, store);
    assert.deepEqual(report.analysisErrors ?? [], []);
    assert.deepEqual(report.resolutionErrors ?? [], []);
    const state = snapshot(store);
    return { state, runs: globalThis.__c87 };
  } finally {
    store.close();
  }
}

const receipts = [];
for (const [modules, reversed, shadow] of [
  [5, false, false],
  [7, false, false],
  [7, true, false],
  [7, false, true],
  [7, true, true],
]) {
  const input = source(modules, reversed, shadow);
  const old = await run(original, "reference", reversed, input);
  const reference = await run(observed, "reference", reversed, input);
  const early = await run(observed, "early", reversed, input);
  assert.deepEqual(
    reference.state,
    old.state,
    "counter instrumentation changed output",
  );
  assert.deepEqual(early.state, old.state, "early reuse changed output");
  for (const run of reference.runs) {
    const pass = run.stages["standard-provenance"];
    assert.ok(pass.outcomes["active-cycle"] > 0);
  }
  for (const run of early.runs) {
    assert.ok(run.stages["standard-provenance"].earlyHits > 0);
  }
  const identities = new Map(
    old.state.symbols.map(({ id, identity }) => [id, identity]),
  );
  const proofs = old.state.links
    .filter((row) =>
      ["println", "unknown", "f0", "created"].includes(row.targetName),
    )
    .map(({ kind, targetName, targetId, resolution, data, libraries }) => ({
      kind,
      targetName,
      resolution,
      provenance: data?.assumes ?? [],
      target: identities.get(targetId) ?? null,
      reason: data?.uncertainty ?? data?.reason ?? null,
      library: libraries?.[0]?.unit ?? null,
    }));
  assert.ok(
    proofs.some(
      (row) =>
        row.kind === "macros" &&
        row.targetName === "println" &&
        row.library === "std",
    ),
  );
  if (shadow) {
    assert.ok(
      proofs.some(
        (row) =>
          row.kind === "macros" &&
          row.targetName === "println" &&
          row.resolution === "resolved",
      ),
    );
    assert.ok(
      proofs.some(
        (row) =>
          row.targetName === "created" && row.resolution === "unresolved",
      ),
    );
  }
  assert.ok(
    proofs.some(
      (row) => row.targetName === "unknown" && row.resolution === "unresolved",
    ),
  );
  receipts.push({
    modules,
    reversed,
    shadow,
    proofs,
    reference: reference.runs,
    early: early.runs,
  });
}
console.log(JSON.stringify(receipts, null, 2));
