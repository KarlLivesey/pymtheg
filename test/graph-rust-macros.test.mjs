// SPDX-License-Identifier: MIT
// Source-only Rust macros: textual macro_rules! scope, macro_use, standard
// macros, and what an opaque or failed macro leaves open.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { check, graph } from "./rust-source-graph.mjs";

// Each case's target is the one rustc prints
// (evidence/w2-c2/compiler-controls.mjs).
const recall = JSON.parse(
  await readFile(
    new URL("./fixtures/graph-rust/macro-recall.json", import.meta.url),
    "utf8",
  ),
);
for (const c of recall)
  test("rustc macro scope: " + c.name, async () => {
    const g = await graph(c.files);
    for (const expected of c.definite ?? []) {
      g.one(expected.name, expected.identity, expected.kind ?? "calls");
      for (const targets of g.targets(expected.name, expected.kind ?? "calls"))
        for (const target of targets) {
          if (expected.file) assert.equal(target.file, expected.file);
          if (expected.start !== undefined)
            assert.equal(target.range.start, expected.start);
        }
    }
    for (const name of c.unresolved ?? []) g.unknown(name);
    for (const expected of c.would ?? [])
      g.unverified(expected.name, expected.identity);
    if (c.candidateMacros)
      assert.equal(g.targets("m", "macros")[0].length, c.candidateMacros);
    for (const name of c.unresolvedMacros ?? []) g.unknown(name, "macros");
  });

for (const [name, sources, checks] of [
  [
    "macro calls use textual project definitions; token trees are opaque",
    {
      "src/lib.rs": `fn before() { m!(); }
macro_rules! m { () => { fn generated() {} } }
fn after() { m!(); missing!(); generated(); }
mod inner { macro_rules! local { () => {} } fn run() { local!(); } }
fn outside() { local!(); }`,
    },
    [
      ["each", "src/lib.rs", "m", [null, "m"], "macros"],
      ["unknown", "missing", "macros"],
      ["unknown", "generated"],
      ["symbols", "generated", []],
      ["each", "src/lib.rs", "local", ["inner::local", null], "macros"],
    ],
  ],
  [
    "a failed macro_use module before a child keeps the inherited macro open",
    {
      "src/main.rs":
        "macro_rules! m {()=>{1u8}} #[macro_use] mod broken; mod child;",
      "src/broken.rs": "pub fn broken( {",
      "src/child.rs": "pub fn run(){m!();}",
    },
    [["unverified", "m", "m", "macros"]],
  ],
  [
    "an unknown macro invalidates receiver inference after it",
    {
      "src/main.rs":
        "struct A; impl A {fn take(self)->u16{2}} fn run(a:A)->u16 {unknown!(a);a.take()}",
    },
    [["unknown", "a.take"]],
  ],
])
  test(name, async () => check(await graph(sources), checks));
