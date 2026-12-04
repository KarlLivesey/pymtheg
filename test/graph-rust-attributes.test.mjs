// SPDX-License-Identifier: MIT
// Attributes and Cargo manifests: an attribute that may be a macro withholds
// the links it could change, test-only items carry their condition, and the
// edition and targets are read from the manifest as Cargo reads it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { contentHash } from "../dist/graph/index.js";
import { graph, lib, pkg } from "./rust-graph-harness.mjs";

const rustModule = new URL(
  process.env.RUST_TEST_MODULE ?? "../dist/graph/languages/rust/index.js",
  import.meta.url,
);
const { crates } = await import(new URL("./cargo.js", rustModule));
const { readToml } = await import(new URL("./toml.js", rustModule));
const facts = (xs, paths = ["src/lib.rs"]) =>
  crates(
    Object.entries(xs).map(([path, text]) => ({
      path,
      text,
      hash: contentHash(text),
      status: "clean",
      diagnostics: [],
    })),
    new Set(paths),
  );
// Edition 2018+ resolves `use a::f` to b::a::f; 2015 reads it from the root.
const editionSource =
  "mod a{pub fn f()->u16{2}}mod b{mod a{pub fn f()->u8{1}}use a::f;pub fn run()->u8{let x:u8=f();x}}";

test("the edition is read from the manifest, including workspace inheritance", async () => {
  // Offline Cargo accepts each spelling; the u8 annotation proves b::a::f.
  for (const spelling of [
    "edition.workspace=true",
    "edition={workspace=true}",
    "[package.edition]\nworkspace=true",
  ]) {
    const docs = {
      "Cargo.toml":
        '[workspace]\nmembers=["app"]\n[workspace.package]\nedition="2024"',
      "app/Cargo.toml": '[package]\nname="app"\nversion="0.1.0"\n' + spelling,
    };
    (await graph({ "app/src/lib.rs": editionSource }, docs)).one(
      "f",
      "b::a::f",
    );
  }
  assert.equal(
    facts({ "Cargo.toml": '[package]\nname="app"' })[0].edition,
    "2015",
  );
});

test("an unreadable manifest gives no definite edition-dependent link", async () => {
  for (const fragment of [
    "edition={workspace=",
    '"edition"="2024',
    "garbage ???",
    'edition="2024"\nedition="2015"',
    "edition=2024",
  ]) {
    const manifest = '[package]\nname="app"\n' + fragment;
    (await graph(lib(editionSource), { "Cargo.toml": manifest })).unknown("f");
  }
});

test("Cargo manifest spellings normalize to the same targets and dependencies", async () => {
  const tomlCases = JSON.parse(
    await readFile(
      new URL("./fixtures/graph-rust/round11-toml.json", import.meta.url),
      "utf8",
    ),
  );
  for (const fixture of tomlCases.cases) {
    assert.deepEqual(
      JSON.parse(JSON.stringify(readToml(fixture.text))),
      tomlCases.expected,
      fixture.label,
    );
    const cs = facts(
      {
        "Cargo.toml": fixture.text,
        "dep/Cargo.toml":
          '[package]\nname="dep-pkg"\nversion="0.1.0"\nedition.workspace=true',
      },
      ["custom.rs", "worker.rs", "second.rs", "dep/src/lib.rs"],
    );
    const c = cs.find((c) => c.kind === "lib" && c.manifest === "Cargo.toml");
    assert.deepEqual(
      [c.root, c.name, c.edition],
      ["custom.rs", "library", "2021"],
    );
    assert.equal(cs.find((c) => c.root === "worker.rs").edition, "2018");
    assert.equal(cs.find((c) => c.root === "dep/src/lib.rs").edition, "2024");
    assert.ok(
      c.dependencies.some(
        (e) =>
          e.name === "dep_alias" &&
          e.conditions.includes('any(feature="activate")'),
      ),
    );
    assert.ok(
      c.dependencies.some(
        (e) => e.name === "gated" && e.conditions.includes('feature="gate"'),
      ),
    );
  }
});

test("#[test] and #[bench] items exist only under cfg(test)", async () => {
  for (const attr of ["test", "bench"]) {
    // Native test accepts; bench uses feature(test) with the Bencher signature.
    const bench = attr === "bench";
    const header = bench ? "#![feature(test)]\nextern crate test;" : "";
    const param = bench ? "_b:&mut test::Bencher" : "";
    const caller = bench ? "b:&mut test::Bencher" : "";
    const g = await graph(
      lib(
        `${header}#[${attr}]fn f(${param}){}#[cfg(test)]mod inside{pub fn run(${caller}){super::f(${bench ? "b" : ""})}}`,
      ),
    );
    g.one("super::f", "f");
    assert.deepEqual(g.symbols.find((s) => s.name === "f").data.conditions, [
      "test",
    ]);
    // In a normal build the test item is absent: f() is other::f.
    (
      await graph(
        lib(
          `${header}#[${attr}]fn f(${param}){}mod other{pub fn f()->u8{1}}#[cfg(not(test))]use other::f;#[cfg(not(test))]fn run()->u8{f()}`,
        ),
      )
    ).one("f", "other::f");
  }
  // An empty glob does not shadow the standard #[test].
  const glob = await graph(
    lib("mod empty{}use empty::*;#[test]fn f(){}#[cfg(test)]fn run(){f()}"),
  );
  glob.one("f", "f");
});

test("an attribute that may be a macro withholds the item it could replace", async () => {
  // Each opaque case: a proc-macro could replace the u8 method with another.
  const opaque = [
    ...["test", "bench", "derive", "global_allocator"].map(
      (name) =>
        `use pm::${name};pub struct A;pub trait Tr{fn f(self)->u16;}#[${name}]impl A{pub fn f(self)->u8{1}}fn run(a:A)->u16{a.f()}`,
    ),
    "use pm::replace;pub struct A;#[replace]impl A{pub fn f(self)->u8{1}}fn run(a:A)->u16{a.f()}",
    "macro_rules! derive{()=>{}}struct A;#[derive]impl A{pub fn f(self)->u8{1}}fn run(a:A){a.f();}",
    "#[macro_use(derive)]extern crate pm;struct A;#[derive(Clone)]impl A{pub fn f(self)->u8{1}}fn run(a:A){a.f();}",
  ];
  for (const source of opaque) {
    const g = await graph(lib(source));
    g.unverified("a.f", "impl A::f");
    assert.equal(
      g.symbols.find((s) => s.identity === "impl A::f").data
        .underOpaqueAttribute,
      true,
      source,
    );
  }
  // A tool path bound to a macro is opaque; the bare tool attribute is not.
  for (const [tool, attr] of [
    ["clippy", "skip"],
    ["diagnostic", "on_unimplemented"],
  ]) {
    const g = await graph(
      lib(
        `mod ${tool}{pub use pm::${attr};}mod m{use super::${tool};#[${tool}::${attr}]pub fn h()->u8{1}}fn run()->u16{m::h()}`,
      ),
    );
    g.unverified("m::h", "m::h");
    const control = await graph(
      lib(`mod m{#[${tool}::anything]pub fn h()->u8{1}}fn run()->u8{m::h()}`),
    );
    control.one("m::h", "m::h");
  }
  // An unseen crate that names no attribute does not shadow (E4 assumes an
  // uncaptured crate binds no prelude attribute name).
  for (const source of [
    "#[macro_use]extern crate pm;struct A;#[derive]impl A{pub fn f(self)->u8{1}}fn run(a:A){a.f();}",
    "make_import!();struct A;#[derive]impl A{pub fn f(self)->u8{1}}fn run(a:A){a.f();}",
  ])
    (await graph(lib(source))).one("a.f", "impl A::f");
});

test("a readable #[macro_use] crate shadows only the attributes it exports", async () => {
  const pmExports = (name) =>
    `use proc_macro::TokenStream;#[proc_macro_attribute]pub fn ${name}(_:TokenStream,x:TokenStream)->TokenStream{x}`;
  const manifests = {
    "Cargo.toml": pkg("app") + '[dependencies]\npm={path="pm"}\n',
    "pm/Cargo.toml": pkg("pm") + "[lib]\nproc-macro=true",
  };
  const child = (name) =>
    graph(
      {
        "src/lib.rs":
          "#[macro_use]extern crate pm;mod child;fn run(a:child::A){a.f();}",
        "src/child.rs":
          "pub struct A;#[derive(Debug)]impl A{pub fn f(self)->u8{1}}",
        "pm/src/lib.rs": pmExports(name),
      },
      manifests,
    );
  (await child("derive")).unverified("a.f", "impl A::f");
  (await child("other")).one("a.f", "impl A::f");
  // A glob re-export of the proc-macro crate exposes its real names.
  const bridge = await graph(
    {
      "src/lib.rs":
        "#[macro_use]extern crate bridge;struct A;#[derive(Debug)]impl A{pub fn f(self)->u8{1}}fn run(a:A){a.f();}",
      "bridge/src/lib.rs": "pub use pm::*;",
      "pm/src/lib.rs": pmExports("derive"),
    },
    {
      "Cargo.toml": pkg("app") + '[dependencies]\nbridge={path="bridge"}\n',
      "bridge/Cargo.toml":
        pkg("bridge") + '[dependencies]\npm={path="../pm"}\n',
      "pm/Cargo.toml": pkg("pm") + "[lib]\nproc-macro=true",
    },
  );
  bridge.unverified("a.f", "impl A::f");
});

test("proc-macro exports are macros, not function call targets", async () => {
  // Native Cargo imports the macro; an ordinary pm::f(...) call is E0423.
  const g = await graph(
    {
      "src/lib.rs": "use pm::f;fn run(){pm::f();}",
      "pm/src/lib.rs":
        "use proc_macro::TokenStream;#[proc_macro]pub fn f(input:TokenStream)->TokenStream{input}",
    },
    {
      "Cargo.toml":
        '[workspace]\nmembers=["pm"]\n[package]\nname="app"\nedition="2024"\n[dependencies]\npm={path="pm"}',
      "pm/Cargo.toml":
        '[package]\nname="pm"\nversion="0.1.0"\nedition="2024"\n[lib]\nproc-macro=true',
    },
  );
  g.one("pm::f", "f", "imports");
  g.unknown("pm::f");
});
