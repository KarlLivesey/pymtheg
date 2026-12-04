// SPDX-License-Identifier: MIT
// C-112, grammar patch 0015: an outer attribute on a later tuple element.
// Shaped like Bevy's `bevy_render` root, whose plugin tuple ends with
// `#[cfg(feature = "tracing-tracy")] diagnostic::RenderDiagnosticsPlugin`.
// Before the patch the vendored grammar rejected the whole root file, so its
// `mod diagnostic;` and every link in it were lost. The cfg condition must
// land on the link of the element it decorates, not on its neighbours.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  LanguageRegistry,
  SqliteGraphStore,
  indexProject,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";

const MANIFEST = `[package]
name = "render"
version = "0.1.0"
edition = "2024"

[features]
default = ["tracing-tracy"]
tracing-tracy = []
second = []
`;
const ROOT = `mod diagnostic;

pub struct StoragePlugin;
pub struct ViewPlugin;
pub struct PlainA;
pub struct PlainB;

pub fn storage_id() -> u8 {
    1
}

pub fn plugins() {
    let _set = (
        StoragePlugin,
        #[cfg(feature = "tracing-tracy")]
        diagnostic::RenderDiagnosticsPlugin,
    );
    let _two = (
        StoragePlugin,
        #[cfg(feature = "tracing-tracy")]
        #[cfg(feature = "second")]
        diagnostic::TracyPlugin
    );
    let _first = (#[cfg(feature = "second")] ViewPlugin, StoragePlugin);
    let _plain = (PlainA, PlainB);
    let _ids = [storage_id(), #[cfg(feature = "second")] diagnostic::diagnostic_id()];
}
`;
const DIAGNOSTIC = `pub struct RenderDiagnosticsPlugin;
pub struct TracyPlugin;

pub fn diagnostic_id() -> u8 {
    2
}
`;

async function index(files) {
  const root = mkdtempSync(join(tmpdir(), "pymtheg-rust-tuple-"));
  const store = new SqliteGraphStore(join(root, "graph.sqlite"), "c112");
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, "project", path)), { recursive: true });
      writeFileSync(join(root, "project", path), text);
    }
    const report = await indexProject(
      join(root, "project"),
      new LanguageRegistry([rust]),
      store,
    );
    const symbols = store.findSymbols();
    const byId = new Map(symbols.map((symbol) => [symbol.id, symbol]));
    const links = store
      .links()
      .filter((link) => link.file === "src/lib.rs" && link.kind !== "contains")
      .map((link) => {
        const target = byId.get(link.targetId);
        return {
          kind: link.kind,
          name: link.targetName,
          target: target ? `${target.file}:${target.identity}` : null,
          conditions: link.data?.conditions ?? [],
        };
      });
    return { report, symbols, links };
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const named = (links, name) => links.filter((link) => link.name === name);
const rustc = spawnSync("rustc", ["--version"], { encoding: "utf8" });

test(
  "the tuple fixture is valid Rust with the feature on and off (rustc)",
  { skip: rustc.status !== 0 && "rustc not installed" },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "pymtheg-rustc-tuple-"));
    try {
      mkdirSync(join(dir, "diagnostic"));
      writeFileSync(join(dir, "lib.rs"), ROOT);
      writeFileSync(join(dir, "diagnostic", "mod.rs"), DIAGNOSTIC);
      for (const features of [
        [],
        ["tracing-tracy"],
        ["tracing-tracy", "second"],
      ]) {
        const run = spawnSync(
          "rustc",
          [
            "--edition",
            "2024",
            "--crate-type",
            "lib",
            "--emit=metadata",
            "-A",
            "warnings",
            "--crate-name",
            "render",
            "--out-dir",
            dir,
            ...features.flatMap((f) => ["--cfg", `feature="${f}"`]),
            join(dir, "lib.rs"),
          ],
          { encoding: "utf8" },
        );
        assert.equal(run.status, 0, `${features}: ${run.stderr}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("patch 0015: a cfg on a later tuple element belongs to that element's link", async () => {
  const { report, symbols, links } = await index({
    "Cargo.toml": MANIFEST,
    "src/lib.rs": ROOT,
    "src/diagnostic/mod.rs": DIAGNOSTIC,
  });
  assert.deepEqual(report.failed, []);
  // The root parses, so its module declaration owns the diagnostic file.
  assert.ok(
    symbols.some(
      (symbol) =>
        symbol.file === "src/lib.rs" &&
        symbol.kind === "module" &&
        symbol.identity === "diagnostic",
    ),
  );
  const tracy = 'feature="tracing-tracy"';
  const second = 'feature="second"';
  // Bevy's shape: the last element, trailing comma, scoped path.
  assert.deepEqual(named(links, "diagnostic::RenderDiagnosticsPlugin"), [
    {
      kind: "values",
      name: "diagnostic::RenderDiagnosticsPlugin",
      target: "src/diagnostic/mod.rs:RenderDiagnosticsPlugin",
      conditions: [tracy],
    },
  ]);
  // Two attributes on a final element without a trailing comma.
  assert.deepEqual(named(links, "diagnostic::TracyPlugin"), [
    {
      kind: "values",
      name: "diagnostic::TracyPlugin",
      target: "src/diagnostic/mod.rs:TracyPlugin",
      conditions: [tracy, second],
    },
  ]);
  // The elements before and after a decorated one keep no condition.
  assert.deepEqual(
    named(links, "StoragePlugin").map((link) => link.conditions),
    [[], [], []],
  );
  // A first-element attribute, as the grammar already read it.
  assert.deepEqual(
    named(links, "ViewPlugin").map((link) => [link.target, link.conditions]),
    [["src/lib.rs:ViewPlugin", [second]]],
  );
  // An ordinary tuple and an attributed array element, unchanged.
  for (const name of ["PlainA", "PlainB", "storage_id"])
    assert.deepEqual(
      named(links, name).map((link) => link.conditions),
      [[]],
      name,
    );
  assert.deepEqual(named(links, "diagnostic::diagnostic_id"), [
    {
      kind: "calls",
      name: "diagnostic::diagnostic_id",
      target: "src/diagnostic/mod.rs:diagnostic_id",
      conditions: [second],
    },
  ]);
});

test("patch 0015: malformed tuple attributes still fail the file", async () => {
  for (const tuple of [
    '(1u8, #[cfg(feature = "second")])',
    '(1u8, #[cfg(feature = "second")], 2u8)',
    '(1u8 #[cfg(feature = "second")] 2u8)',
    '(1u8, #![cfg(feature = "second")] 2u8)',
  ]) {
    const { report, links } = await index({
      "Cargo.toml": MANIFEST,
      "src/lib.rs": `pub fn f() {\n    let _t = ${tuple};\n}\n`,
    });
    assert.deepEqual(report.failed, ["src/lib.rs"], tuple);
    assert.deepEqual(links, [], tuple);
  }
});
