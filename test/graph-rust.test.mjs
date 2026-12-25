// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readdir,
  readFile,
  mkdtemp,
  mkdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  checkLanguageConformance,
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import { parseInWorkers } from "../dist/graph/parse-pool.js";
import * as graphStore from "../dist/graph/store.js";

const fixtureRoot = new URL("./fixtures/graph-rust/", import.meta.url);
async function fixtures(dir = fixtureRoot, prefix = "") {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory())
      result.push(
        ...(await fixtures(new URL(entry.name + "/", dir), path + "/")),
      );
    else if (entry.name === "Cargo.toml" || path.endsWith(".rs"))
      result.push({
        path,
        text: await readFile(new URL(entry.name, dir), "utf8"),
        ...(entry.name === "Cargo.toml"
          ? { context: true }
          : path.endsWith("broken.rs")
            ? { status: "failed" }
            : {}),
      });
  }
  return result;
}
async function project(inputs, run, registry = languageRegistry([rust])) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-rust-test-"));
  const store = openSqliteGraphStore(":memory:", "rust-tests");
  try {
    for (const { path, text } of inputs) {
      await mkdir(dirname(join(scratch, path)), { recursive: true });
      await writeFile(join(scratch, path), text);
    }
    const report = await indexProject(
      scratch,
      registry,
      graphStore.graphStorage(store),
    );
    assert.deepEqual(
      [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
      [],
    );
    await run(store, report, scratch);
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
const manifest = {
  path: "Cargo.toml",
  text: '[package]\nedition="2024"\nname = "example"\nversion = "0.1.0"\n',
};
const lib = (text) => ({ path: "src/lib.rs", text });
const selector = (store, link) =>
  graphStore.findSymbols(store).find((s) => s.id === link.targetId);
const calls = (store, name) =>
  graphStore
    .links(store)
    .filter((l) => /^(local-)?calls$/.test(l.kind) && l.targetName === name);
function resolved(store, name, identity, file) {
  const values = calls(store, name);
  assert.ok(values.length, name);
  for (const l of values) {
    assert.equal(l.resolution, "resolved", name);
    assert.equal(selector(store, l).identity, identity);
    if (file) assert.equal(selector(store, l).file, file);
  }
}
function unresolved(store, name, kind = "calls") {
  const values = graphStore
    .links(store)
    .filter((l) => l.kind === kind && l.targetName === name);
  assert.ok(values.length, name);
  for (const l of values) assert.equal(l.resolution, "unresolved", name);
}

test("Rust sample workspace passes exact-position conformance including Unicode, failed and candidate facts", async () => {
  const expected = JSON.parse(
    await readFile(
      new URL("./fixtures/graph-rust/expected.json", import.meta.url),
      "utf8",
    ),
  );
  await checkLanguageConformance(rust, await fixtures(), expected);
});

test("Rust sample: module layouts, private sibling calls, imports, distinct impls and workspace binaries", async () => {
  await project(await fixtures(), async (store, report, root) => {
    assert.deepEqual(report.failed, ["app/src/broken.rs"]);
    const crate = graphStore
      .findSymbols(store, { file: "app/src/lib.rs" })
      .find((s) => s.key === "file");
    assert.equal(crate.data.unitKind, "crate");
    assert.equal(crate.data.crateName, "sample_app");
    assert.equal(
      graphStore
        .findSymbols(store, { file: "app/src/driver.rs" })
        .find((s) => s.key === "file").data.targetKind,
      "bin",
    );
    assert.equal(
      graphStore
        .findSymbols(store, { file: "app/src/tree/mod.rs" })
        .find((s) => s.key === "file").data.unitKind,
      "module",
    );
    resolved(store, "super::flat::private", "private", "app/src/flat.rs");
    resolved(store, "self::leaf::leaf", "leaf", "app/src/tree/leaf.rs");
    unresolved(store, "renamed::special");
    unresolved(store, "inline::inside");
    unresolved(store, "Alias::new");
    unresolved(store, "A::new");
    unresolved(store, "B::new");
    resolved(store, "sample_app::A::new", "impl A::new", "app/src/lib.rs");
    // C-10: flat.rs proves an owned A at the autoref step; run() has an
    // opaque statement macro in its block.
    assert.deepEqual(
      calls(store, "a.own")
        .map((l) => [l.file, l.resolution])
        .sort(),
      [
        ["app/src/flat.rs", "resolved"],
        ["app/src/lib.rs", "unresolved"],
      ],
    );
    unresolved(store, "foreign");
    unresolved(store, "globbed");
    unresolved(store, "unknown.speak");
    unresolved(store, "std::mem::drop");
    assert.equal(
      calls(store, "private").filter((l) => l.resolution === "resolved").length,
      0,
    );
    // Two written calls, plus the call in local_macro!'s body derived at its
    // invocation in run() (unresolved there: external_macro! is opaque).
    assert.equal(
      calls(store, "private").filter((l) => l.resolution === "unresolved")
        .length,
      3,
    );
    assert.equal(
      graphStore.findSymbols(store, { name: "local" })[0].data.visibility,
      "private",
    );
    assert.deepEqual(
      graphStore
        .findSymbols(store, { name: "speak" })
        .map((s) => s.identity)
        .sort(),
      ["Speak::speak", "impl Speak for A::speak", "impl Speak for B::speak"],
    );
    assert.equal(
      graphStore
        .links(store)
        .filter((l) => l.kind === "implements" && l.resolution === "resolved")
        .length,
      // Each impl, and each impl's method to the trait's method.
      4,
    );
    assert.equal(
      graphStore
        .links(store)
        .find((l) => l.kind === "macros" && l.targetName === "local_macro")
        .resolution,
      "resolved",
    );
    unresolved(store, "external_macro", "macros");
    unresolved(store, "later", "macros");
    const collision = calls(store, "collision")[0];
    assert.equal(collision.resolution, "resolved");
    assert.deepEqual(
      collision.candidates
        .map(
          (c) =>
            graphStore.findSymbols(store).find((s) => s.id === c.id).identity,
        )
        .sort(),
      ["left::collision", "right::collision"],
    );
    // No cargo/rustc is available to the parser even in this controlled PATH.
    const before = new Map(
      graphStore
        .findSymbols(store)
        .map((s) => [s.file + ":" + s.identity + ":" + s.ordinal, s.id]),
    );
    const file = join(root, "app/src/lib.rs");
    await writeFile(
      file,
      "// inserted 😀 comment\n" + (await readFile(file, "utf8")),
    );
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = "/nonexistent";
      await indexProject(
        root,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
      );
    } finally {
      process.env.PATH = oldPath;
    }
    for (const s of graphStore.findSymbols(store))
      assert.equal(
        s.id,
        before.get(s.file + ":" + s.identity + ":" + s.ordinal),
      );
  });
  // The graph of a batch parsed on worker threads is the one a parse in this
  // thread, as so little text gets, gives, row for row.
  const many = [
    ...(await fixtures()).map((file) =>
      file.path === "app/src/lib.rs"
        ? { ...file, text: file.text + "\nmod many;\n" }
        : file,
    ),
    ...Array.from({ length: 70 }, (_, i) => ({
      path: `app/src/many/m${i}.rs`,
      text: `use super::m${(i + 1) % 70}::f${(i + 1) % 70};\npub fn f${i}() { f${(i + 1) % 70}(); }\n`,
    })),
    {
      path: "app/src/many/mod.rs",
      text:
        "use other::test;\nmacro_rules! body { () => { helper(); } }\nmod tests;\n" +
        Array.from({ length: 70 }, (_, i) => `pub mod m${i};\n`).join(""),
    },
    {
      path: "app/src/many/tests.rs",
      text: "fn helper() {}\n#[test] fn t() { body!(); }\n",
    },
  ];
  const rows = (store) =>
    JSON.stringify([graphStore.findSymbols(store), graphStore.links(store)]);
  let here;
  await project(many, async (store) => {
    here = rows(store);
    // A call in a macro body has the conditions the analysis gives its
    // invocation: the parent's import replaces the standard `test`.
    assert.deepEqual(
      calls(store, "helper").map((l) => l.data.conditions),
      [[]],
    );
  });
  await project(
    many,
    async (store) => assert.equal(rows(store), here),
    languageRegistry([
      {
        ...rust,
        parseMany: (sources, signal) =>
          parseInWorkers(
            new URL("../dist/graph/languages/rust/parse.js", import.meta.url),
            "parseRust",
            sources,
            { signal, threads: 2 },
          ),
      },
    ]),
  );
});

test("Rust resolution negative controls: no parent-module leakage, type guessing, generic capture or local shadow guessing", async () => {
  await project(
    [
      manifest,
      lib(`
struct T; impl T { fn f(&self) {} fn new() -> Self { T } }
fn imported() {} fn root_only() {}
mod child { fn caller() { root_only(); super::root_only(); } }
fn generic<T>(x: T) { T::new(); x.f(); }
fn caller(x: T, imported: fn()) {
 imported(); x.f(); let y = T::new(); y.f();
 { let x = 1; x.f(); } x.f();
 for imported in [1] { imported(); }
 if let Some(imported) = None::<fn()> { imported(); }
}
fn block_import() { { use crate::root_only as scoped; scoped(); } scoped(); }
fn unknown() { missing::T::new(); std::f(); }
`),
    ],
    async (store) => {
      unresolved(store, "root_only");
      resolved(store, "super::root_only", "root_only");
      assert.equal(
        calls(store, "T::new").filter((l) => l.resolution === "unresolved")
          .length,
        1,
      );
      assert.equal(
        calls(store, "T::new").filter((l) => l.resolution === "resolved")
          .length,
        1,
      );
      // Local bindings target caller, never the outer function.
      for (const l of calls(store, "imported"))
        assert.equal(selector(store, l)?.identity, "caller");
      resolved(store, "y.f", "impl T::f");
      unresolved(store, "missing::T::new");
      // The written std path may name std's `f`, never the checkout's T::f.
      for (const l of calls(store, "std::f"))
        assert.notEqual(l.resolution, "resolved");
      assert.equal(
        calls(store, "x.f").filter((l) => l.resolution === "resolved").length,
        2, // C-10: caller(x: T) twice; the generic and the shadowing integer stay unresolved
      );
      assert.equal(
        calls(store, "x.f").filter((l) => l.resolution === "unresolved").length,
        2,
      );
      assert.deepEqual(
        calls(store, "scoped")
          .map((l) => l.resolution)
          .sort(),
        ["resolved", "unresolved"],
      );
    },
  );
});

test("Rust globs, duplicate layouts, cfg alternatives and multi-namespace imports resolve to their set; an opaque glob with one known target remains unresolved", async () => {
  await project(
    [
      manifest,
      lib(`mod a { pub fn f() {} } mod b { pub fn f() {} }
mod both; use crate::a::*; use crate::b::*; fn run() { f(); both::g(); }
mod uncertain { use crate::a::*; use external::*; fn run() { f(); } }
#[cfg(feature = "x")] fn h() {}
#[cfg(not(feature = "x"))] fn h() {}
fn any_build() { h(); }
#[cfg(feature = "x")] fn x_build() { h(); }
mod ns { pub struct S {} #[allow(non_snake_case)] pub fn S() {} }
use ns::S;
`),
      { path: "src/both.rs", text: "pub fn g() {}" },
      { path: "src/both/mod.rs", text: "pub fn g() {}" },
    ],
    async (store) => {
      assert.deepEqual(
        calls(store, "f")
          .map((l) => l.resolution)
          .sort(),
        ["resolved", "unresolved"],
      );
      assert.equal(calls(store, "both::g")[0].resolution, "resolved");
      // cfg alternatives: every one, or the one that can build with the site.
      const h = calls(store, "h").map((l) => l.candidates.length || l.targetId);
      assert.equal(h.length, 2);
      assert.ok(h.includes(2), JSON.stringify(h));
      assert.ok(
        h.some((x) => typeof x === "string"),
        JSON.stringify(h),
      );
      // `use ns::S` binds the struct and the function: both.
      const use = graphStore
        .links(store)
        .find((l) => l.kind === "imports" && l.targetName.endsWith("ns::S"));
      assert.equal(use.resolution, "resolved");
      assert.equal(use.candidates.length, 2);
    },
  );
});

test("Rust Cargo context changes re-resolve cached sources and workspace dependency aliases", async () => {
  const inputs = [
    {
      path: "Cargo.toml",
      text: '[workspace]\nmembers = ["app", "dep-*"]\n[workspace.dependencies]\nrenamed = { package = "dep-real", path = "dep-real" }\n',
    },
    {
      path: "app/Cargo.toml",
      text: '[package]\nedition="2024"\nname = "app"\n[dependencies]\nrenamed.workspace = true\n',
    },
    {
      path: "dep-real/Cargo.toml",
      text: '[package]\nedition="2024"\nname = "dep-real"\n',
    },
    { path: "dep-real/src/lib.rs", text: "pub fn f() {}" },
    {
      path: "app/src/lib.rs",
      text: "fn run() { renamed::f(); dep_real::f(); }",
    },
  ];
  await project(inputs, async (store, report, root) => {
    resolved(store, "renamed::f", "f", "dep-real/src/lib.rs");
    unresolved(store, "dep_real::f");
    await writeFile(
      join(root, "app/Cargo.toml"),
      '[package]\nedition="2024"\nname = "app"\n[dependencies]\nrenamed = "1"\n',
    );
    const repeat = await indexProject(
      root,
      languageRegistry([rust]),
      graphStore.graphStorage(store),
    );
    assert.equal(repeat.indexed, 0);
    const [external] = calls(store, "renamed::f");
    assert.equal(external.resolution, "library");
    assert.equal(external.targetId, null);
    assert.deepEqual(
      external.libraries.map(({ ...target }) => {
        delete target.id;
        return target;
      }),
      [
        {
          ecosystem: "cargo",
          unit: "renamed",
          symbol: "f",
          evidence: "qualified-path",
        },
      ],
    );
    unresolved(store, "dep_real::f");
  });
});

test("Rust failed-file causes clear when the file is fixed and reindexed", async () => {
  await project(
    [
      manifest,
      lib("mod broken;mod good;fn r(){broken::f();good::f();}"),
      { path: "src/broken.rs", text: "pub fn f(){let x=;}" },
      { path: "src/good.rs", text: "pub fn f(){}" },
    ],
    async (store, report, root) => {
      assert.deepEqual(report.failed, ["src/broken.rs"]);
      const failed = calls(store, "broken::f")[0];
      assert.equal(failed.resolution, "unresolved");
      assert.equal(failed.targetId, null);
      assert.deepEqual(failed.candidates, []);
      assert.equal(failed.data.uncertainty, "invalid-code");
      assert.deepEqual(failed.data.cause, { files: ["src/broken.rs"] });
      assert.equal(Object.hasOwn(failed.data, "targets"), false);
      assert.deepEqual(
        graphStore.findSymbols(store, { file: "src/broken.rs" }),
        [],
      );
      resolved(store, "good::f", "f", "src/good.rs");
      await writeFile(join(root, "src/broken.rs"), "pub fn f(){}");
      const fixed = await indexProject(
        root,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
      );
      assert.deepEqual(fixed.failed, []);
      resolved(store, "broken::f", "f", "src/broken.rs");
      assert.equal(calls(store, "broken::f")[0].data.cause, undefined);
      assert.equal(calls(store, "broken::f")[0].data.uncertainty, undefined);
    },
  );
});

test("Rust items carry their doc comment as a note, and the file its inner doc", async () => {
  const text = [
    "// Licence header.",
    "#![allow(dead_code)]",
    "//! The shop crate.",
    "//! Sells things.",
    "",
    "/// A cart.",
    "///",
    "/// Not thread-safe.",
    "#[derive(Debug)]",
    "pub struct Cart { n: u32 }",
    "",
    '#[doc = "Adds the items."]',
    "pub fn total(c: &Cart) -> u32 { c.n }",
    "",
    "// A plain comment.",
    "fn bare() {}",
    "",
    "/// Batches events.",
    "// NOTE: ordinary comments between a doc comment and its item are whitespace.",
    "#[derive(Clone)]",
    "pub struct Batch;",
    "",
    "//// Four slashes: an ordinary comment.",
    "fn four() {}",
    "",
  ].join("\n");
  const result = await rust.parse({ path: "src/lib.rs", text });
  const notes = Object.fromEntries(
    result.symbols.map((s) => [`${s.kind} ${s.name}`, s.data?.doc]),
  );
  assert.equal(notes["module src/lib.rs"], "The shop crate.\nSells things.");
  assert.equal(notes["struct Cart"], "A cart.\n\nNot thread-safe.");
  assert.equal(notes["function total"], "Adds the items.");
  assert.equal(notes["function bare"], undefined);
  assert.equal(notes["struct Batch"], "Batches events.");
  assert.equal(notes["function four"], undefined);
});
