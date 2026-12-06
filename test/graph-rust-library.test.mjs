// SPDX-License-Identifier: MIT
// Standard library targets: core, alloc and std names are credited only through a proven receiver,
// prelude or import, at the edition and compiler floor the manifest allows.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { graph as index, indexed } from "./rust-graph-harness.mjs";
import { macroLock, registrySource } from "./graph-rust-macro-lock.mjs";
import * as graphStore from "../dist/graph/store.js";

const manifest = (edition = "2021", body = "") =>
  `[package]\nname="app"\nversion="0.1.0"\nedition="${edition}"\n${body}`;
/** Each site's library answer, project target identity, or null. */
const graph = async (sources, manifests = { "Cargo.toml": manifest() }) =>
  (await index(sources, manifests, {}, { clean: true })).library;
const indexFixture = indexed;

test("core inherent dot calls need a proven receiver and first probe", async () => {
  const fixture = new URL("./fixtures/rust-c31/", import.meta.url);
  const source = await readFile(new URL("src/lib.rs", fixture), "utf8");
  const cargo = await readFile(new URL("Cargo.toml", fixture), "utf8");
  const lookup = await graph({ "src/lib.rs": source }, { "Cargo.toml": cargo });
  for (const [call, symbol] of [
    ["read(&[]).unwrap", "option::Option::unwrap"],
    ["write().unwrap", "result::Result::unwrap"],
    ["borrowed.is_some", "option::Option::is_some"],
    ["text.len", "str::len"],
    ['r"words".as_bytes', "str::as_bytes"],
    ["'a'.is_alphabetic", "char::is_alphabetic"],
    ["2u32.pow", "u32::pow"],
    ["count.to_le_bytes", "u32::to_le_bytes"],
    ["text.parse", "str::parse"],
    ['"standard".len', "str::len"],
    ['"core".len', "str::len"],
    ["value.unwrap", "option::Option::unwrap"],
  ])
    assert.deepEqual(
      lookup("calls", call),
      [
        {
          ecosystem: "rust-std",
          unit: "core",
          symbol,
          evidence: "declaring-owner",
        },
      ],
      call,
    );
  assert.equal(lookup("calls", "custom.unwrap")[0]?.unit, undefined);
  // The one trait method of the name in scope: str declares no `to_string`.
  assert.deepEqual(lookup("calls", '"words".to_string'), [
    {
      ecosystem: "rust-std",
      unit: "alloc",
      symbol: "string::ToString::to_string",
      evidence: "declaring-owner",
    },
  ]);
  for (const call of [
    "changed.len",
    "text.parse().unwrap",
    'b"words".len',
    'br"words".len',
    'c"words".as_ptr',
    "b'a'.is_alphabetic",
    "1.max",
    "probe.choose",
    "reference.single",
    "blanket.blanketed",
    "wrapped.selected",
    "other.earlier",
    "option.len",
    "mutable.is_some",
  ])
    assert.deepEqual(lookup("calls", call), [null], call);
  assert.deepEqual(lookup("calls", "switching.choose"), [null, null]);
});

test("std calls carry declared return types through chains", async () => {
  const lookup = await graph({
    "src/lib.rs": `use std::collections::HashMap;
#[derive(Clone)]
pub struct Foo;
impl Foo {
  pub fn bar(&self) -> u32 { 0 }
  pub fn make() -> Option<Foo> { None }
  // A std alias names the type its methods come from.
  pub fn open() -> std::io::Result<Foo> { Ok(Foo) }
}
pub fn chains(v: Vec<Foo>, m: HashMap<u32, Foo>, s: String, foo: Foo) -> std::io::Result<usize> {
  Foo::make().unwrap().bar();
  Foo::open().unwrap().bar();
  m.get(&1).unwrap().bar();
  v.first().unwrap().bar();
  v.iter().next().unwrap().bar();
  s.chars().count();
  foo.clone().bar();
  Vec::<u8>::new().len();
  // A std type's function from the one trait that supplies it.
  let _ = String::from("x");
  let _ = std::path::PathBuf::from("p");
  let _: u8 = Default::default();
  assert!(Foo::make().is_some());
  Ok(std::fs::read_to_string("x")?.len())
}
mod own {
  pub struct S;
  impl S { pub fn clone(&self) -> u8 { 0 } }
  fn check(s: S) { s.clone(); }
}
mod deref {
  #[derive(Clone)]
  pub struct W(Vec<u8>);
  impl std::ops::Deref for W {
    type Target = Vec<u8>;
    fn deref(&self) -> &Vec<u8> { &self.0 }
  }
  fn check(w: W) { w.clone(); }
}
mod competing {
  trait Capacity { fn capacity(self) -> usize; }
  impl Capacity for String { fn capacity(self) -> usize { 0 } }
  fn check(s: String) { s.capacity(); }
}
mod elsewhere {
  fn check(s: String) { s.capacity(); }
  pub struct Y;
  impl AsRef<str> for Y { fn as_ref(&self) -> &str { "" } }
  impl missing::Lookup for Y { fn len(&self) -> usize { 0 } }
  fn count(v: Vec<u8>) -> usize { v.len() }
  fn view(s: String) -> usize { AsRef::<str>::as_ref(&Y).len() + s.as_ref().len() }
  fn lower(t: &str) -> String { t.to_lowercase() }
  pub const NAME: &str = "x";
  fn named() -> usize { self::NAME.len() + NAME.trim().len() }
  fn made() -> usize {
    let made = vec![1u8];
    let text = format!("{}", 1);
    made.len() + text.len() + format!("x").trim().len()
  }
  mod shadowed {
    macro_rules! vec { () => { 0u8 } }
    fn own() { let shadow = vec![]; shadow.len(); }
  }
}`,
  });
  const std = (unit, symbol) => [
    { ecosystem: "rust-std", unit, symbol, evidence: "declaring-owner" },
  ];
  for (const call of [
    "Foo::make().unwrap().bar",
    "Foo::open().unwrap().bar",
    "m.get(&1).unwrap().bar",
    "v.first().unwrap().bar",
    "v.iter().next().unwrap().bar",
    "foo.clone().bar",
  ])
    assert.deepEqual(lookup("calls", call), ["impl Foo::bar"], call);
  assert.deepEqual(
    lookup("calls", "m.get"),
    std("std", "collections::HashMap::get"),
  );
  assert.deepEqual(
    lookup("calls", "v.first"),
    std("core", "slice::[T]::first"),
  );
  assert.deepEqual(
    lookup("calls", "s.chars().count"),
    std("core", "iter::Iterator::count"),
  );
  assert.deepEqual(
    lookup("calls", 'std::fs::read_to_string("x")?.len'),
    std("alloc", "string::String::len"),
  );
  // A checkout type's std trait method links to the trait method.
  assert.deepEqual(
    lookup("calls", "foo.clone"),
    std("core", "clone::Clone::clone"),
  );
  // A std type's function from the one trait that supplies it.
  for (const [call, unit, symbol] of [
    ["String::from", "core", "convert::From::from"],
    ["std::path::PathBuf::from", "core", "convert::From::from"],
    ["Default::default", "std", "default::Default::default"],
  ])
    assert.deepEqual(
      lookup("calls", call).map((t) => t && `${t.unit}:${t.symbol}`),
      [`${unit}:${symbol}`],
      call,
    );
  assert.deepEqual(
    lookup("calls", "Vec::<u8>::new().len"),
    std("alloc", "vec::Vec::len"),
  );
  // In a std macro's arguments, as outside it.
  assert.deepEqual(
    lookup("calls", "Foo::make().is_some"),
    std("core", "option::Option::is_some"),
  );
  // An inherent method comes first; a deref target may have its own.
  assert.deepEqual(lookup("calls", "s.clone"), ["own::impl S::clone"]);
  // A checkout impl of a std trait adds no method the probe does not know.
  assert.deepEqual(
    lookup("calls", "s.as_ref"),
    std("core", "convert::AsRef::as_ref"),
  );
  // An impl for a checkout type adds no candidate to a std receiver.
  assert.deepEqual(lookup("calls", "v.len"), std("alloc", "vec::Vec::len"));
  // A module const types the value it names, bare or by path.
  assert.deepEqual(lookup("calls", "self::NAME.len"), std("core", "str::len"));
  assert.deepEqual(lookup("calls", "NAME.trim"), std("core", "str::trim"));
  // alloc's inherent `str` methods, documented on std's primitive.
  assert.deepEqual(
    lookup("calls", "t.to_lowercase"),
    std("alloc", "str::to_lowercase"),
  );
  // A std macro's value has the type rustc gives every input of it; a
  // workspace macro of the same name leaves it unknown.
  assert.deepEqual(lookup("calls", "made.len"), std("alloc", "vec::Vec::len"));
  assert.deepEqual(
    lookup("calls", "text.len"),
    std("alloc", "string::String::len"),
  );
  assert.deepEqual(
    lookup("calls", 'format!("x").trim'),
    std("core", "str::trim"),
  );
  assert.deepEqual(lookup("calls", "shadow.len"), [null]);
  assert.deepEqual(lookup("calls", "w.clone"), [null]);
  // A checkout trait's by-value method comes before String's `&self` one,
  // but only where the trait is in scope.
  assert.deepEqual(lookup("calls", "s.capacity"), [
    null,
    ...std("alloc", "string::String::capacity"),
  ]);
});

test("pattern, for and closure bindings take their type from the bound value", async () => {
  const lookup = await graph({
    "src/lib.rs": `pub struct Foo;
impl Foo { pub fn bar(&self) -> u32 { 0 } }
pub enum Shape { One(Foo), Two { foo: Foo } }
pub fn f(v: Vec<Foo>, o: Option<Foo>, s: Shape) {
  if let Some(x) = &o { x.bar(); }
  match s { Shape::One(q) => { q.bar(); } Shape::Two { foo: w } => { w.bar(); } }
  for (index, item) in v.iter().enumerate() { item.bar(); }
  v.iter().for_each(|c| { c.bar(); });
  let _ = o.map(|d| d.bar());
  let _ = v.iter().filter(|h| h.bar() > 0).count();
}`,
  });
  for (const call of ["x.bar", "q.bar", "w.bar", "item.bar", "c.bar", "d.bar"])
    assert.deepEqual(lookup("calls", call), ["impl Foo::bar"], call);
  // `filter` passes `&&Foo`: a reference to a reference is not typed.
  assert.deepEqual(lookup("calls", "h.bar"), [null]);
});

test("core slice methods require a proved slice at their first receiver probe", async () => {
  const lookup = await graph({
    "src/lib.rs": `#![no_std]
type Bytes = [u8];
fn call<T>(input: &[T], mutable: &mut [T], bytes: &Bytes, array: &[T; 1], nested: &&[T]) {
  input.len();
  input.split_first();
  input.chunks(1);
  mutable.iter_mut();
  bytes.as_ptr();
  mutable.len();
  array.len();
  nested.len();
}`,
  });
  for (const [call, name] of [
    ["input.len", "len"],
    ["input.split_first", "split_first"],
    ["input.chunks", "chunks"],
    ["mutable.iter_mut", "iter_mut"],
    ["bytes.as_ptr", "as_ptr"],
  ])
    assert.deepEqual(lookup("calls", call), [
      {
        ecosystem: "rust-std",
        unit: "core",
        symbol: `slice::[T]::${name}`,
        evidence: "declaring-owner",
      },
    ]);
  for (const call of ["mutable.len", "array.len", "nested.len"])
    assert.deepEqual(lookup("calls", call), [null]);
});

test("core method ownership follows the Cargo compiler floor", async (t) => {
  const source = `#![no_std]
    trait FloatExtension { fn abs(self) -> f32; }
    impl FloatExtension for f32 { fn abs(self) -> f32 { self } }
    fn calls(a: f32, b: f64, text: &str) {
      a.abs();
      b.signum();
      text.len();
      1f32.max(2.0);
      1f64.max(2.0);
      0xff32.max(2);
    }`;
  // Below the table's release a no_std crate's core method is proved only
  // when no trait in scope could supply the name instead (FloatExtension::abs).
  for (const [label, cargo, coreAbs] of [
    ["2021", manifest(), false],
    ["1.85", manifest("2021", 'rust-version="1.85.0"'), false],
    ["1.98", manifest("2021", 'rust-version="1.98.0"'), true],
    ["2015", manifest("2015"), false],
  ])
    await t.test(label, async (t) => {
      const store = await indexFixture(t, {
        "Cargo.toml": cargo,
        "src/lib.rs": source,
      });
      const links = graphStore.links(store);
      function check(call, symbol, available) {
        const link = links.find(
          (l) => l.kind === "calls" && l.targetName === call,
        );
        assert.ok(link, call);
        if (available) {
          assert.equal(link.resolution, "library", call);
          assert.equal(link.libraries[0].unit, "core", call);
          assert.equal(link.libraries[0].symbol, symbol, call);
        } else {
          assert.equal(link.resolution, "unresolved", call);
          assert.match(
            link.data.uncertainty,
            /^core-method-owner-version-unverified\b/,
            call,
          );
        }
      }
      check("a.abs", "f32::abs", coreAbs);
      check("b.signum", "f64::signum", true);
      check("text.len", "str::len", true);
      check("1f32.max", "f32::max", true);
      check("1f64.max", "f64::max", true);
      assert.equal(
        links.find((l) => l.targetName === "0xff32.max").resolution,
        "unresolved",
      );
    });
  const lookup = await graph(
    { "member/src/lib.rs": source },
    {
      "Cargo.toml":
        '[workspace]\nmembers=["member"]\n[workspace.package]\nrust-version="1.98"\n',
      "member/Cargo.toml": manifest("2021", "rust-version.workspace=true"),
    },
  );
  assert.equal(lookup("calls", "a.abs")[0]?.symbol, "f32::abs");
});

test("extension methods, a type alias, and a local enum do not become library member links", async (t) => {
  // An empty Cargo cache of the test's own, offline: the fixture's
  // dependencies are not downloaded, whatever the machine's cache holds.
  await registrySource(t, []);
  const fixture = new URL("./fixtures/graph-rust-library/", import.meta.url);
  const text = await readFile(new URL("src/lib.rs", fixture), "utf8");
  const cargo = await readFile(new URL("Cargo.toml", fixture), "utf8");
  const lookup = await graph({ "src/lib.rs": text }, { "Cargo.toml": cargo });
  assert.deepEqual(lookup("calls", "std::path::Path::into"), [null]);
  assert.deepEqual(lookup("calls", "path.into"), [null]);
  assert.deepEqual(lookup("calls", "keccak::State1600::iter"), [null]);
  assert.deepEqual(lookup("calls", "state.iter"), [null]);
  assert.deepEqual(lookup("calls", "RopeSlice::starts_with"), [null]);
  assert.deepEqual(lookup("calls", "self.chars"), [null]);
  assert.deepEqual(lookup("calls", "query"), [null]);
  assert.deepEqual(lookup("types", "Error"), ["error_shape::Error"]);
  assert.deepEqual(lookup("values", "Error::Missing"), [
    "error_shape::Error::Missing",
  ]);
});

test("prelude credit requires the edition and a clear lexical namespace", async () => {
  const older = await graph(
    { "src/lib.rs": "fn f<T: TryInto<u8>>() {}" },
    { "Cargo.toml": manifest("2018") },
  );
  assert.deepEqual(older("types", "TryInto"), [null]);
  const lookup = await graph(
    {
      "src/lib.rs": `
    mod local {
      struct Vec;
      fn f(_: Vec) { let Some = |x:u8| x; Some(1); }
    }
    mod glob {
      use serde::*;
      fn f(_: Option<u8>) {}
    }
    mod opaque {
      unknown!();
      fn f(_: String) { println!("unknown"); }
    }
    mod configured {
      #[cfg(feature="x")]
      struct Box;
      fn f(_: Box<u8>) {}
    }
    mod type_alias {
      type FilePath = std::path::Path;
      fn f() { FilePath::new("file"); }
    }
  `,
    },
    { "Cargo.toml": manifest("2024", '[dependencies]\nserde="1"\n') },
  );
  assert.deepEqual(lookup("types", "Vec"), ["local::Vec"]);
  assert.deepEqual(lookup("calls", "Some"), [null]);
  for (const name of ["Option", "String", "Box"])
    assert.deepEqual(lookup("types", name), [null]);
  // A macro path resolves at expansion, where an expanded `println` would
  // be ambiguous with the prelude's (E0659): the opaque module keeps it.
  assert.deepEqual(lookup("macros", "println"), [
    {
      ecosystem: "rust-std",
      evidence: "declared-builtin",
      symbol: "println!",
      unit: "std",
    },
  ]);
  assert.deepEqual(lookup("calls", "FilePath::new"), [null]);
  for (const attribute of ["no_std", "no_implicit_prelude"]) {
    const configured = await graph({
      "src/lib.rs": `#![${attribute}]\nfn f(_: Option<u8>) {}`,
    });
    assert.deepEqual(configured("types", "Option"), [
      attribute === "no_std"
        ? {
            ecosystem: "rust-std",
            unit: "core",
            symbol: "option::Option",
            evidence: "declared-builtin",
          }
        : null,
    ]);
  }
});

test("sysroot names keep their written crate and no_std uses the core prelude", async () => {
  const lookup = await graph({
    "src/lib.rs": `#![no_std]
    extern crate alloc as heap;
    fn f(_: Option<heap::vec::Vec<u8>>, x: &mut u8, y: &mut u8) { core::mem::swap(x, y); }
  `,
  });
  assert.deepEqual(lookup("types", "Option"), [
    {
      ecosystem: "rust-std",
      unit: "core",
      symbol: "option::Option",
      evidence: "declared-builtin",
    },
  ]);
  assert.deepEqual(lookup("types", "heap::vec::Vec"), [
    {
      ecosystem: "rust-std",
      unit: "alloc",
      symbol: "vec::Vec",
      evidence: "import-binding",
    },
  ]);
  assert.deepEqual(lookup("calls", "core::mem::swap"), [
    {
      ecosystem: "rust-std",
      unit: "core",
      symbol: "mem::swap",
      evidence: "qualified-path",
    },
  ]);
});

test("no_core withholds implicit sysroot and ordinary prelude names", async (t) => {
  const store = await indexFixture(t, {
    "Cargo.toml": manifest("2024", "[features]\nbare=[]\n"),
    "src/lib.rs": `
    #![feature(no_core)]
    #![cfg_attr(feature = "bare", no_core)]
    use std::cell::RefCell;
    use core::cell::Cell;
    extern crate core as explicit;
    use explicit::cell::Cell as ExplicitCell;
    fn bare(_: Option<u8>) {}
    #[cfg(not(feature = "bare"))]
    fn hosted(_: Result<(), ()>) {}
    `,
    "src/bin/standalone.rs": `
    #![feature(no_core)]
    #![no_core]
    use std::cell::RefCell;
    use core::cell::Cell;
    fn bare(_: Option<u8>) {}
    fn main() {}
    `,
  });
  const links = graphStore.links(store);
  for (const file of ["src/lib.rs", "src/bin/standalone.rs"]) {
    for (const [kind, spelling] of [
      ["imports", "std::cell::RefCell"],
      ["imports", "core::cell::Cell"],
      ["types", "Option"],
    ]) {
      const link = links.find(
        (l) => l.file === file && l.kind === kind && l.targetName === spelling,
      );
      assert.equal(link.resolution, "unresolved", spelling);
      assert.equal(
        link.data.uncertainty,
        "core-prelude-availability-unverified",
      );
    }
  }
  assert.equal(
    graphStore.libraryUses(store, "core", "cell::Cell", 10)[0].targetName,
    "explicit::cell::Cell",
  );
  assert.equal(
    graphStore.libraryUses(store, "std", "result::Result", 10)[0].targetName,
    "Result",
  );
});

test("bare macro_use imports report the unverified exports at a derive", async (t) => {
  // Only a proc-macro crate declares a derive, so a crate whose dependency
  // closure is read and holds none cannot bring one; an unread one can.
  for (const [deps, resolution] of [
    ["", "library"],
    ['[dependencies]\nunread="1"\n', "unresolved"],
  ]) {
    const store = await indexFixture(t, {
      "Cargo.toml": manifest(
        "2024",
        '[dependencies]\nhelper={path="helper"}\n',
      ),
      "src/lib.rs":
        "#[macro_use] extern crate helper; #[derive(Default)] struct Item;",
      "helper/Cargo.toml": manifest().replace('"app"', '"helper"') + deps,
      "helper/src/lib.rs": "#[macro_export] macro_rules! ping { () => {} }",
    });
    const derive = graphStore
      .links(store)
      .find((l) => l.kind === "macros" && l.targetName === "Default");
    assert.equal(derive.resolution, resolution, deps);
    if (resolution === "unresolved")
      assert.equal(derive.data.uncertainty, "macro-use-exports-unverified");
  }
});

test("Rust links name shared prelude and known imports or explain the blocker", async (t) => {
  const store = await indexFixture(t, {
    "Cargo.toml": manifest(
      "2024",
      '[features]\nbare=[]\n[dependencies]\nwire={package="bytes",version="1.11.1"}\n',
    ),
    "Cargo.lock": macroLock([["bytes", "1.11.1"]], "0.1.0"),
    "src/lib.rs": `
    #![cfg_attr(feature = "bare", no_std)]
    use core::cell::RefCell;
    use wire::Bytes;
    extern crate wire as byte_crate;

    // After redb's LRU cache.
    fn get_mut(cached: Option<&mut (u8, bool, u8)>) {
        assert_eq!(1, 1);
        if let Some((value, second_chance, _)) = cached {
            *value = 1;
            *second_chance = true;
        }
    }
    mod shadow {
        struct Some(u8);
        type Result<T> = Option<T>;
        fn f(input: Result<Some>) { if let Option::Some(Some(_)) = input {} }
    }
    mod disabled {
        #![no_implicit_prelude]
        fn f(_: Option<u8>) {}
    }
    mod opaque {
        unknown!();
        fn f(_: Option<u8>) {}
    }
    mod glob {
        use wire::*;
        fn f(_: Option<u8>) {}
    }
    fn no_alloc_prelude(_: String) {}
    `,
    // The actix-web pin contains an AnyOrSome file without a mod entry.
    "src/any_or_some.rs": `
    enum AnyOrSome<T> { Any, Item(T) }
    fn item<T>(value: AnyOrSome<T>) -> Option<T> {
        match value { AnyOrSome::Any => None, AnyOrSome::Item(v) => Some(v) }
    }
    `,
    "admin/threads-seq.rs": "fn elapsed() -> i32 { let end = 1; end }",
  });
  const links = graphStore.links(store);
  for (const link of links) {
    if (
      link.resolution !== "resolved" &&
      !link.libraries?.some(({ symbol }) => symbol)
    )
      assert.ok(link.data?.uncertainty?.trim(), JSON.stringify(link));
  }
  const ref = (kind, targetName, scope = "", file = "src/lib.rs") => {
    const hits = links.filter(
      (link) =>
        link.kind === kind &&
        link.targetName === targetName &&
        link.data?.scope === scope &&
        link.file === file,
    );
    assert.equal(hits.length, 1, `${file} ${scope} ${kind} ${targetName}`);
    return hits[0];
  };
  const target = (...args) =>
    ref(...args).libraries?.map(({ unit, symbol }) => [unit, symbol]);
  assert.deepEqual(target("patterns", "Some", "get_mut"), [
    ["core", "option::Option::Some"],
  ]);
  assert.deepEqual(target("patterns", "Option::Some", "shadow::f"), [
    ["core", "option::Option::Some"],
  ]);
  assert.deepEqual(target("macros", "assert_eq", "get_mut"), [
    ["core", "assert_eq!"],
  ]);
  assert.deepEqual(target("imports", "core::cell::RefCell"), [
    ["core", "cell::RefCell"],
  ]);
  assert.equal(
    ref("imports", "wire::Bytes").data.uncertainty,
    "dependency-not-downloaded",
  );
  assert.equal(ref("patterns", "Some", "shadow::f").resolution, "resolved");
  assert.equal(ref("types", "Result", "shadow").resolution, "resolved");
  for (const [scope, reason] of [
    ["disabled", "no-implicit-prelude-binding-unverified"],
    ["opaque", "opaque-item-may-shadow-name"],
    [
      "glob",
      "glob-import-unverified|namespace/import/alias structure is unknown",
    ],
  ]) {
    const link = ref("types", "Option", scope);
    assert.equal(link.resolution, "unresolved");
    assert.match(link.data.uncertainty, new RegExp(reason));
  }
  assert.equal(
    ref("types", "String").data.uncertainty,
    "shared-core-prelude-binding-unavailable",
  );
  assert.equal(
    ref("values", "None", "item", "src/any_or_some.rs").data.uncertainty,
    "crate-placement-unavailable",
  );
  assert.equal(
    ref("values", "end", "elapsed", "admin/threads-seq.rs").data.uncertainty,
    "crate-placement-unavailable",
  );
  assert.equal(ref("imports", "wire").data.uncertainty, "whole-crate-import");
});

test("opaque module items cannot replace a known explicit import in its namespace", async () => {
  const lookup = await graph({
    "src/lib.rs": `
    mod explicit {
      use std::collections::HashMap;
      macro_rules! items { () => { fn other() {} }; }
      items!();
      fn yes(_: HashMap<String, String>) {}
      fn block() {
        macro_rules! inner { () => { struct HashMap; }; }
        inner!();
        let _: HashMap;
      }
    }
    mod glob {
      use std::collections::*;
      macro_rules! items { () => { struct HashMap; }; }
      items!();
      fn no(_: HashMap) {}
    }
  `,
  });
  assert.deepEqual(lookup("types", "HashMap"), [
    {
      ecosystem: "rust-std",
      unit: "std",
      symbol: "collections::HashMap",
      evidence: "import-binding",
    },
    null,
    null,
  ]);
  assert.deepEqual(
    lookup("types", "String"),
    Array(2).fill({
      ecosystem: "rust-std",
      unit: "std",
      symbol: "string::String",
      evidence: "declared-builtin",
    }),
  );
});
