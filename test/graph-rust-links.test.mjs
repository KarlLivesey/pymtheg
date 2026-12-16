// SPDX-License-Identifier: MIT
// Source-only Rust links: given a small crate, which written names link to
// which items, and which stay open because the source does not prove one
// target. Rows marked "rustc" were checked against the compiler's output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { check, graph, pkg } from "./rust-source-graph.ts";

const lib = (text) => ({ "src/lib.rs": text });
const legacyImport =
  "mod a{pub fn f()->u16{2}}mod b{mod a{pub fn f()->u8{1}}use a::f;pub fn run()->u16{f() as u16}}";
/** A workspace whose app depends on dep as `section` says. */
const withDep = (section, source, extra = {}) => [
  {
    "app/src/lib.rs": source,
    "dep/src/lib.rs": "pub fn f()->u8{3}",
    ...extra,
  },
  {
    "Cargo.toml": '[workspace]\nmembers=["app","dep"]\n',
    "app/Cargo.toml": pkg("app") + section,
    "dep/Cargo.toml": pkg("dep"),
  },
];

const CASES = [
  [
    "nested groups, self imports, module aliases and re-exports keep their scope",
    lib(`mod a { pub mod b { pub fn f() {} } pub fn no_import() {} }
use crate::a::{self as api, b::{self, f as renamed}};
fn run(){ api::no_import(); b::f(); renamed(); no_import(); }
mod reexport { pub use crate::a::b::f as exported; }
fn other(){ reexport::exported(); }`),
    undefined,
    [
      ["one", "api::no_import", "a::no_import"],
      ["one", "b::f", "a::b::f"],
      ["one", "renamed", "a::b::f"],
      ["unknown", "no_import"],
      ["one", "reexport::exported", "a::b::f"],
    ],
  ],
  [
    "impls of distinct types and traits never conflate their members; dispatch stays open",
    lib(`struct A; struct B; trait Speak { fn f(&self) {} }
impl A { fn new() -> Self { A } fn method(&self) {} }
impl B { fn new() -> Self { B } }
impl Speak for A { fn f(&self) {} }
impl Speak for B { fn f(&self) {} }
fn run(a: A, b: B, t: &dyn Speak) { A::new(); B::new(); A::missing(); a.method(); b.method(); t.f(); a.new(); }`),
    undefined,
    [
      ["one", "A::new", "impl A::new"],
      ["one", "B::new", "impl B::new"],
      ["one", "a.method", "impl A::method"],
      ["unknown", "b.method"],
      // A trait object's method call goes through the trait's method.
      ["one", "t.f", "Speak::f"],
      ["unknown", "A::missing"],
      ["unknown", "a.new"],
      [
        "symbols",
        "f",
        ["Speak::f", "impl Speak for A::f", "impl Speak for B::f"],
      ],
    ],
  ],
  [
    "trait objects and impl Trait reach the trait's method unless another method competes",
    lib(`trait Base { fn base(&self); } trait Speak: Base { fn f(&self); }
impl dyn Base { fn base(&self) {} }
impl dyn Speak { fn base() {} }
trait Speak2 { fn g(&self); } trait Ext { fn g(&self) {} } impl<T: ?Sized> Ext for T {}
trait Read { fn read(&self); }
impl dyn Read { fn read(&self) {} }
impl dyn Read + Send + Sync { fn base(&self) {} }
fn run(t: &dyn Speak, b: Box<dyn Speak>, i: impl Speak, x: Box<dyn Speak2>) { t.base(); b.f(); i.f(); x.g(); }
fn clash(r: &'static dyn Read, value: &impl Read) { r.read(); value.read(); }`),
    undefined,
    [
      ["one", "t.base", "Base::base"],
      ["one", "b.f", "Speak::f"],
      ["one", "i.f", "Speak::f"],
      ["unknown", "x.g"],
      // rustc E0034: both the trait and the inherent impl offer read.
      ["unknown", "r.read"],
      ["one", "value.read", "Read::read"],
    ],
  ],
  [
    "a method called in std macro arguments is typed from its receiver's value",
    lib(`pub struct A; impl A { pub fn new() -> A { A } pub fn f(&self) -> u8 { 1 } pub fn b(&self) -> B { B } }
pub struct B; impl B { pub fn f(&self) -> u8 { 2 } }
fn run() { let a = A::new(); assert_eq!(1, a.f()); assert_eq!(2, a.b().f()); assert_eq!(2, A::new().b().f()); }`),
    undefined,
    [
      ["one", "a.f", "impl A::f"],
      ["one", "a.b().f", "impl B::f"],
      ["one", "A::new().b().f", "impl B::f"],
    ],
  ],
  [
    "a checkout type's method through a standard pointer to it",
    lib(`use std::rc::Rc;
use std::sync::Arc;
use std::cell::Ref;
pub struct W; impl W { pub fn find(&self) -> u8 { 1 } }
pub struct V; impl V { pub fn find(&self) -> u8 { 2 } }
fn run(a: Arc<W>, b: Box<W>, r: Rc<W>, c: Ref<W>) { a.find(); b.find(); r.find(); c.find(); }`),
    undefined,
    [
      ["one", "a.find", "impl W::find"],
      ["one", "b.find", "impl W::find"],
      ["one", "r.find", "impl W::find"],
      // Any std type the std table shows dereferencing to its parameter.
      ["one", "c.find", "impl W::find"],
    ],
  ],
  [
    "#[path] modules bind the named file, never a similarly named one",
    {
      "src/lib.rs":
        '#[path="actual.rs"] mod named; fn run(){named::f(); wrong::f();}',
      "src/actual.rs": "pub fn f() {}",
      "src/named.rs": "pub fn wrong() {}",
      "src/wrong.rs": "pub fn f() {}",
    },
    undefined,
    [
      ["one", "named::f", "f"],
      ["unknown", "wrong::f"],
    ],
  ],
  [
    "opaque external globs never invent paths",
    lib(`use external::prelude::*; use another::prelude::*;
fn run() { absent(); external::missing(); }`),
    undefined,
    [
      ["unknown", "absent"],
      ["unknown", "external::missing"],
    ],
  ],
  [
    "a blanket generic impl does not attach a method to a same-named type",
    lib(
      "struct T; trait Speak { fn f(&self); } impl<T> Speak for T { fn f(&self) {} } fn run(x: T) { x.f(); }",
    ),
    undefined,
    [["unknown", "x.f"]],
  ],
  [
    "bare calls inside impls see free functions, never impl members",
    lib(`struct A; fn same() {} use std::mem::size_of;
impl A { fn same() { same(); } fn size_of(&self) { size_of::<Self>(); Self::same(); } }`),
    undefined,
    [
      ["one", "same", "same"],
      ["unknown", "size_of"],
      ["one", "Self::same", "impl A::same"],
    ],
  ],
  [
    "a parameter's type keeps its scope under a shadowing local type",
    lib(`struct A; impl A { fn f(&self) {} }
fn run(x: A) { struct A; impl A { fn f(&self) {} } x.f(); }`),
    undefined,
    [["one", "x.f", "impl A::f"]],
  ],
  [
    "rustc: edition 2015 imports start at the crate root",
    lib(legacyImport),
    { "Cargo.toml": pkg("app", "2015") },
    [["one", "f", "a::f"]],
  ],
  [
    "rustc: edition 2024 imports are relative to the module; a lib edition overrides the package's",
    lib(legacyImport),
    { "Cargo.toml": pkg("app", "2015") + '[lib]\nedition="2024"\n' },
    [["one", "f", "b::a::f"]],
  ],
  [
    "an unknown edition keeps both possible import targets",
    lib(legacyImport),
    { "Cargo.toml": '[package]\nname="app"\nedition.workspace=true\n' },
    [
      ["unverified", "f", "a::f"],
      ["unverified", "f", "b::a::f"],
    ],
  ],
  [
    "platform-dependent dependency aliases never pick a branch",
    {
      "src/lib.rs": "fn f(){ choice::f(); }",
      "one/src/lib.rs": "pub fn f() {}",
      "two/src/lib.rs": "pub fn f() {}",
    },
    {
      "Cargo.toml":
        pkg("app") +
        "[target.'cfg(unix)'.dependencies]\nchoice={ path=\"one\" }\n[target.'cfg(windows)'.dependencies]\nchoice={ path=\"two\" }\n",
      "one/Cargo.toml": pkg("one"),
      "two/Cargo.toml": pkg("two"),
    },
    [["unknown", "choice::f"]],
  ],
  [
    "rustc: a cfg(all()) target dependency is present",
    ...withDep(
      "[target.'cfg(all())'.dependencies]\ndep={path=\"../dep\"}\n",
      "pub fn run()->u8{dep::f()}",
    ),
    [["one", "dep::f", "f"]],
  ],
  [
    "a target dependency for an unproved platform stays open",
    ...withDep(
      '[target.\'cfg(target_os="linux")\'.dependencies]\ndep={path="../dep"}\n',
      "pub fn run()->u8{dep::f()}",
    ),
    [["unverified", "dep::f", "f"]],
  ],
  [
    "an optional dependency is proved only at a site gated on its feature",
    ...withDep(
      '[dependencies]\ndep={path="../dep",optional=true}\n',
      'pub fn a()->u8{dep::f()}\n#[cfg(feature="dep")]pub fn b()->u8{dep::f()}',
    ),
    [["each", "app/src/lib.rs", "dep::f", [null, "f"]]],
  ],
  [
    "a dev dependency is proved in tests and cfg(test) code only",
    ...withDep(
      '[dev-dependencies]\ndep={path="../dep"}\n',
      "fn a()->u8{dep::f()}\n#[cfg(test)]fn b()->u8{dep::f()}",
      { "app/tests/use_dep.rs": "fn c()->u8{dep::f()}" },
    ),
    [
      ["each", "app/src/lib.rs", "dep::f", [null, "f"]],
      ["each", "app/tests/use_dep.rs", "dep::f", ["f"]],
    ],
  ],
  [
    "an unsupported cfg predicate never proves a link",
    lib("#[cfg(unsupported(a))]fn f(){}fn r(){f()}"),
    undefined,
    [["unknown", "f"]],
  ],
  [
    "a statement macro from a dependency leaves later locals unproved",
    lib(
      "pub fn f() -> u32 {\n    let kept = 2;\n    other_crate::declare!();\n    kept\n}\n",
    ),
    { "Cargo.toml": pkg("app") + '[dependencies]\nother_crate="1"\n' },
    [["unknown", "kept", "values"]],
  ],
];

for (const [name, sources, manifests, checks] of CASES)
  test(name, async () => check(await graph(sources, manifests), checks));

test("rustc: an unreadable file is failed whole; a present explicit binding still resolves beside its failed glob", async () => {
  const broken =
    "pub fn g()->u8{fn gap()->u8{1}gap::<>()} #[derive(Default,Debug)]pub struct A;";
  const own = "#[derive(Default,Debug)]pub struct A;impl A{pub fn new()->A{A}}";
  const g = await graph({
    "src/lib.rs": `mod broken;mod t;#[allow(unused_imports)]use broken::*;use t::A;pub fn f()->A{A::default()}pub fn n()->A{A::new()}`,
    "src/broken.rs": broken,
    "src/t.rs": own,
  });
  const failed = g.files.find((f) => f.path === "src/broken.rs").result;
  assert.equal(failed.status, "failed");
  assert.ok(failed.diagnostics.length);
  assert.equal(
    g.symbols.some((s) => s.file === "src/broken.rs"),
    false,
  );
  g.one("A::new", "impl A::new");
  // Derived Default dispatches through a trait: open, and not blamed on the
  // failed file, since the explicit `use t::A` is present.
  g.unknown("A::default");
  for (const l of g.links.filter((l) => l.targetName === "A::default")) {
    assert.equal(l.data?.cause, undefined);
    assert.match(l.data.uncertainty, /trait-dispatch/);
  }
});
