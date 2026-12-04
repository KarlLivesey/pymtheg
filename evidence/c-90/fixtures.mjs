// SPDX-License-Identifier: MIT
// Compare complete persisted snapshots with the scratch-instrumented resolver.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [dist, scratch] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(resolve(dist, path)));
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("graph/index.js");
const { default: rust } = await load("graph/languages/rust/index.js");
const { rustDecisionOrder } = await load("graph/languages/rust/resolve.js");
const registry = new LanguageRegistry([rust]);
const manifest = (edition = "2021") =>
  `[package]\nname = "testcase"\nedition = "${edition}"\n[lib]\npath = "lib.rs"\n`;
const check =
  "pub fn check() { assert_eq!(target(), 1); target(); }\nfn target() -> i32 { 1 }";
const cycle = (reverse = false) => {
  const indices = reverse ? [4, 3, 2, 1, 0] : [0, 1, 2, 3, 4];
  return indices
    .map(
      (i) =>
        `mod a${i} { pub use super::*; pub fn f${i}() {} } pub use a${i}::*;`,
    )
    .join("\n");
};
const payload =
  "#[macro_export] macro_rules! payload { ($($t:tt)*) => {{ 0 }} }";
const crossCrate = {
  "Cargo.toml": manifest() + '[dependencies]\nprovider = {path = "provider"}\n',
  "provider/Cargo.toml": manifest().replace("testcase", "provider"),
  "provider/lib.rs": payload,
};
const cases = {
  cyclicAbsence: { "lib.rs": cycle() + "\n" + check },
  reverseGlobs: { "lib.rs": cycle(true) + "\n" + check },
  explicitAlias: {
    "lib.rs": `use crate::payload as assert_eq; ${payload}\n${check}`,
  },
  shadowedAliases: {
    "lib.rs": `${payload}
mod reexports { pub use crate::payload as r#assert_eq; }
use reexports::*;
pub fn inner() {
  use std::assert_eq;
  assert_eq!(1, 1);
}
${check}`,
  },
  possibleAliasOnly: {
    "lib.rs": `mod unresolved { pub use crate::missing as assert_eq; }
use unresolved::*;
${check}`,
  },
  guardedAlias: {
    "lib.rs": `${payload}
#[cfg(feature = "selected")] use crate::payload as assert_eq;
#[cfg(not(feature = "selected"))] use std::assert_eq;
${check}`,
  },
  crossCrateGlob: {
    ...crossCrate,
    "lib.rs": `mod exports { pub use provider::payload as assert_eq; }
use exports::*;
${check}`,
  },
  macroUse: {
    ...crossCrate,
    "provider/lib.rs": payload.replace("payload", "assert_eq"),
    "lib.rs": `#[macro_use(assert_eq)] extern crate provider;
${check}`,
  },
  exportedOnly: {
    ...crossCrate,
    "provider/lib.rs": payload.replace("payload", "assert_eq"),
    "lib.rs": `use provider::*; ${check}`,
  },
  textual: {
    "lib.rs": `mod before { pub fn f() { assert_eq!(1, 1); } }
#[macro_use] mod m { macro_rules! assert_eq { ($($t:tt)*) => { 0 } } }
mod after;
${check}`,
    "after.rs": "pub fn f() { assert_eq!(1, 1); }",
  },
  textualAlias2015: {
    "Cargo.toml": manifest("2015"),
    "lib.rs": `macro_rules! local { ($($t:tt)*) => { 0 } }
use local as assert_eq;
${check}`,
  },
  textualAliasUnknownEdition: {
    "Cargo.toml": manifest().replace(
      'edition = "2021"',
      "edition.workspace = true",
    ),
    "lib.rs": `macro_rules! local { ($($t:tt)*) => { 0 } }
use local as assert_eq;
${check}`,
  },
  textualAliasModern: {
    "lib.rs": `macro_rules! local { ($($t:tt)*) => { 0 } }
use local as assert_eq;
${check}`,
  },
  semanticExport: {
    "Cargo.toml": manifest() + "proc-macro = true\n",
    "lib.rs": `#[proc_macro_derive(assert_eq)]
pub fn implementation(x: proc_macro::TokenStream) -> proc_macro::TokenStream { x }
${check}`,
  },
  unverifiedExport: {
    "Cargo.toml": manifest() + "proc-macro = true\n",
    "lib.rs": `#[cfg_attr(feature = "derive", proc_macro_derive(assert_eq))]
pub fn implementation(x: proc_macro::TokenStream) -> proc_macro::TokenStream { x }
${check}`,
  },
  failedInput: {
    "lib.rs": `#[macro_use] mod broken;
use broken::*;
${check}`,
    "broken.rs": "unparseable ### ///",
  },
  placementGuards: {
    "lib.rs": `#[cfg_attr(feature = "fast", path = "fast.rs")]
#[cfg_attr(not(feature = "fast"), path = "slow.rs")]
mod selected;
pub use selected::*;
${payload}
${check}`,
    "fast.rs": "pub use crate::payload as assert_eq;",
    "slow.rs": "pub fn assert_eq() {}",
  },
  noStd: {
    "lib.rs": `#![no_std]
pub fn f() { vec![1]; assert_eq!(1, 1); }`,
  },
  noPrelude: {
    "lib.rs": `#![no_implicit_prelude]
${check}`,
  },
  qualifiedShadow: {
    "lib.rs":
      "mod std {} pub fn f() { std::assert_eq!(1, 1); core::assert_eq!(1, 1); }",
  },
  generatedRebind: {
    "lib.rs": `${payload}
macro_rules! outer {
  () => {{ use crate::payload as assert_eq; assert_eq!(1, 1); }}
}
outer!();
${check}`,
  },
  generatedWildcard: {
    "lib.rs": `
mod other { pub fn target() -> i32 { 2 } }
macro_rules! outer {
  () => {{ use crate::other::*; assert_eq!(target(), 1); }}
}
outer!();
${check}`,
  },
};

const tables = [
  ["files", "path"],
  ["symbols", "id"],
  ["contexts", "path"],
  ["links", "id"],
  ["candidates", "link, symbol"],
  ["library_targets", "link, id"],
  ["parse_failures", "path"],
];
function rows(database) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return Object.fromEntries(
      tables.map(([table, order]) => [
        table,
        db.prepare(`SELECT * FROM graph_${table} ORDER BY ${order}`).all(),
      ]),
    );
  } finally {
    db.close();
  }
}
async function index(root, db, mode, early, reverse) {
  process.env.C90_MODE = mode;
  process.env.C87_MODE = early ? "early" : "reference";
  process.env.C90_ORDINAL = "1";
  rustDecisionOrder.permute = reverse
    ? (n) => Array.from({ length: n }, (_, i) => n - i - 1)
    : undefined;
  globalThis.__c87 = [];
  const store = new SqliteGraphStore(db, "c90-fixture");
  try {
    const result = await indexProject(root, registry, store);
    assert.deepEqual(result.analysisErrors, []);
    assert.deepEqual(result.resolutionErrors, []);
  } finally {
    store.close();
  }
  assert.ok(globalThis.__c87.length);
  return {
    rows: rows(db),
    runs: globalThis.__c87.map((r) => ({
      prefix: r.rootDigest(),
      completed: r.completedRoots,
      find: r.calls,
      promotion: r.c90.promotion,
      skipped: r.c90.skipped,
      checked: r.c90.checked,
      eligible: r.c90.eligible,
      positive: r.c90.positive,
      positiveSources: r.c90.positiveSources,
      guards: r.c90.unsafeGuards,
      rebinds: r.c90.expansionRebinds,
      imports: r.c90.queried,
      unsafe: r.stages["standard-provenance"].standardUnsafe,
      sources: r.c90.sources,
      failed: r.c90.failedFiles,
      cleared: r.c90.afterFirstClear,
    })),
  };
}

const totals = { comparisons: 0, skipped: 0, checked: 0 };
const receipts = {};
for (const [name, files] of Object.entries(cases)) {
  const work = join(scratch, name);
  const root = join(work, "source");
  for (const [path, source] of Object.entries({
    "Cargo.toml": manifest(),
    ...files,
  })) {
    if (source === null) continue;
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  let fullRows;
  const runs = [];
  for (const early of [false, true]) {
    for (const reverse of [false, true]) {
      const run = `${Number(early)}-${Number(reverse)}`;
      const reference = await index(
        root,
        join(work, run + "-ref.db"),
        "shadow",
        early,
        reverse,
      );
      const negative = await index(
        root,
        join(work, run + "-neg.db"),
        "negative",
        early,
        reverse,
      );
      assert.deepEqual(negative.rows, reference.rows, name + " " + run);
      fullRows ??= reference.rows;
      assert.deepEqual(
        reference.rows,
        fullRows,
        name + " across order and early reuse",
      );
      const prefix = ({ prefix, completed }) => [prefix, completed];
      assert.deepEqual(
        negative.runs.map(prefix),
        reference.runs.map(prefix),
        name,
      );
      totals.comparisons++;
      totals.checked += reference.runs.reduce((n, r) => n + r.checked, 0);
      totals.skipped += negative.runs.reduce((n, r) => n + r.skipped, 0);
      if (!reverse)
        runs.push({
          early,
          reference: reference.runs,
          negative: negative.runs,
        });
    }
  }
  receipts[name] = {
    counts: Object.fromEntries(
      Object.entries(fullRows).map(([key, rows]) => [key, rows.length]),
    ),
    sha256: createHash("sha256").update(JSON.stringify(fullRows)).digest("hex"),
    runs,
  };
}
assert.ok(totals.skipped > 0 && totals.checked > 0);
console.log(JSON.stringify({ totals, cases: receipts }, null, 2));
