// SPDX-License-Identifier: MIT
// Namespaces, bindings, imports, globs and modules: each written name links to the item Rust would choose.
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { graph, lib, noCause, picked, rust } from "./rust-graph-harness.ts";

test("type/value/macro namespaces and constructor forms", async () => {
  const g = await graph(
    lib(
      `fn f() {} fn run(){ struct f { x:u8 } f(); } struct Unit; struct Tuple(u8); struct Named { x:u8 } enum E { Tuple(u8), Named{x:u8}, Unit } fn check(){ Tuple(1); Unit(); Named(); E::Tuple(1); E::Named(); E::Unit(); }`,
    ),
  );
  g.one("f", "f");
  g.one("Tuple", "Tuple");
  g.one("Unit", "Unit");
  g.unknown("Named");
  g.one("E::Tuple", "E::Tuple");
  g.unknown("E::Named");
  g.unknown("E::Unit");
  const shadow = await graph(lib(`fn f(){} fn run(){ struct f(u8); f(1); }`));
  shadow.one("f", "run::f");
});
test("modules inside functions form module scope barriers", async () => {
  const g = await graph(
    lib(
      `pub fn drop(){} pub fn outer(){fn hidden(){} mod inner {pub fn h(){drop(1u8);hidden();crate::drop();super::drop();}} inner::h();}`,
    ),
  );
  g.unknown("drop");
  g.unknown("hidden");
  g.one("inner::h", "outer::inner::h");
  g.one("crate::drop", "drop");
  g.one("super::drop", "drop");
});
test("an explicit parent path places children beside the selected module", async () => {
  for (const wrong of [false, true]) {
    const g = await graph({
      "src/lib.rs": '#[path="../extra/p.rs"] mod p; fn run(){p::child::f();}',
      "extra/p.rs": "pub mod child;",
      "extra/child.rs": "pub fn f(){}",
      ...(wrong ? { "extra/p/child.rs": "pub fn f(){}" } : {}),
    });
    assert.deepEqual(
      g.targets("p::child::f").map((targets) => targets.map((s) => s.file)),
      [["extra/child.rs"]],
    );
  }
});
test("library target names and explicit Cargo renames", async () => {
  const src = {
    "src/lib.rs": "fn run(){bar_name::f();foo::f();renamed::f();}",
    "dep/src/lib.rs": "pub fn f(){}",
  };
  const g = await graph(src, {
    "Cargo.toml":
      '[package]\nedition="2024"\nname="app"\n[dependencies]\nfoo={path="dep"}\nrenamed={package="foo",path="dep"}\n',
    "dep/Cargo.toml":
      '[package]\nedition="2024"\nname="foo"\n[lib]\nname="bar-name"\n',
  });
  g.one("bar_name::f", "f");
  g.unknown("foo::f");
  g.one("renamed::f", "f");
});
test("use sites follow multi-hop reexports and parent imports", async () => {
  const g = await graph({
    "src/lib.rs":
      "mod event; mod user; mod second {pub use crate::event::{EventArray,make};} mod third {pub use super::second::*;} fn run(){crate::third::make();}",
    "src/event/mod.rs": "mod array; pub use array::{EventArray,make};",
    "src/event/array.rs":
      "pub struct EventArray; impl EventArray{pub fn new()->Self{EventArray}} pub fn make(){}",
    "src/user.rs":
      "use crate::third::{EventArray,make}; fn f(x:EventArray){make();EventArray::new();} mod child{fn g(){super::make();}}",
  });
  g.one("make", "make");
  g.one("crate::third::make", "make");
  g.one("super::make", "make");
  g.one("EventArray::new", "impl EventArray::new");
  g.one("EventArray", "EventArray", "types");
});
test("dependency reexports use the destination crate", async () => {
  const g = await graph(
    {
      "src/lib.rs": "fn f(){dep::exported();::dep::exported();dep::missing();}",
      "dep/src/lib.rs": "mod inner{pub fn f(){}} pub use inner::f as exported;",
    },
    {
      "Cargo.toml":
        '[package]\nedition="2024"\nname="app"\n[dependencies]\ndep={path="dep"}\n',
      "dep/Cargo.toml": '[package]\nedition="2024"\nname="dep"\n',
    },
  );
  g.one("dep::exported", "inner::f");
  g.one("::dep::exported", "inner::f");
  g.unknown("dep::missing");
});
test("raw identifiers normalize names, uses and module files", async () => {
  const g = await graph({
    "src/lib.rs":
      "mod r#ref; use crate::r#ref::r#type as r#match; fn run(){r#ref::r#type();r#match();missing::r#type();}",
    "src/ref.rs": "pub fn r#type(){}",
  });
  g.one("ref::type", "type");
  g.one("match", "type");
  g.unknown("missing::type");
  g.one("ref", "$crate", "modules");
});
test("path patterns resolve variants, constructors and constants", async () => {
  const g = await graph(
    lib(
      `enum E{Unit,Tuple(u8),Named{x:u8}} struct S(u8); const C:u8=1; fn f(x:E,y:S,n:u8){match x{E::Unit=>{},E::Tuple(_)=>{},E::Named{x:_}=>{}} if let S(_)=y{} match n{crate::C=>{},_=>{}}}`,
    ),
  );
  for (const name of ["E::Unit", "E::Tuple", "E::Named"])
    g.one(name, name, "patterns");
  g.one("S", "S", "patterns");
  g.one("crate::C", "C", "patterns");
});
test("automatic Cargo targets and build dependencies are crate roots", async () => {
  const sources = {
    "src/lib.rs": "pub fn f(){}",
    "src/bin/a.rs": "fn local(){}fn main(){local();app::f();}",
    "src/bin/b/main.rs": "fn local(){}fn main(){local();}",
    "examples/e.rs": "fn local(){}fn main(){local();}",
    "tests/t.rs": "fn local(){}fn t(){local();}",
    "benches/b.rs": "fn local(){}fn b(){local();}",
    "build.rs": "fn local(){}fn main(){local();}",
    "loose.rs": "fn local(){}fn f(){local();}",
  };
  const g = await graph(sources);
  const ts = g.targets("local");
  assert.equal(ts.filter((t) => t.length === 1).length, 6);
  assert.equal(ts.filter((t) => !t.length).length, 1);
  g.one("app::f", "f");
  const results = await rust.analyze({
    projectId: "review",
    files: g.files,
    // A root outside any checkout: the toolchain's standard macro facts.
    root: tmpdir(),
    contextFiles: g.contextFiles,
    changedFiles: [],
    changedContextFiles: [],
  });
  for (const f of results.files ?? results)
    if (f.path !== "loose.rs")
      assert.equal(
        f.result.symbols.find((s) => s.key === "file").data.unitKind,
        "crate",
        f.path,
      );
});
test("unknown explicit imports cannot fall through to a glob", async () => {
  const g = await graph(
    lib(`use external::f;mod m{pub fn f(){}}use crate::m::*;fn run(){f();}`),
  );
  g.unknown("f");
  const positive = await graph(
    lib(`fn f(){}mod m{pub struct f{x:u8}}fn run(){use crate::m::f;f();}`),
  );
  positive.one("f", "f");
});
test("reexport cycles remain unresolved", async () => {
  const g = await graph(
    lib(
      `mod a{pub use crate::b::f;}mod b{pub use crate::a::f;}fn run(){a::f();}`,
    ),
  );
  g.unknown("a::f");
});
test("raw local bindings shadow and type-check under either identifier spelling", async () => {
  const g = await graph(
    lib(`fn f(){}fn run(){let r#f=||{};f();}fn other(){let f=||{};r#f();}`),
  );
  assert.deepEqual(
    g.targets("f").map((ts) => ts.map((s) => s.identity)),
    [["run"], ["other"]],
  );
  const yes = await graph(
    lib(`struct A;impl A{fn f(&self){}}fn run(r#x:A){x.f();}`),
  );
  yes.one("x.f", "impl A::f");
});
test("glob visibility is evaluated for the importing module", async () => {
  const g = await graph(
    lib(
      `mod a{fn drop(x:u8){}struct String;pub fn g(){}pub(crate) fn c(){}pub(super) fn s(){}pub(in crate::a) fn restricted(){}mod child{use super::*;fn run(){drop(1);restricted();}}}mod b{use crate::a::*;fn run(x:String){drop(x);g();c();s();restricted();}}fn a(){}`,
    ),
  );
  const drops = g.targets("drop");
  assert.equal(drops[0][0].identity, "a::drop");
  assert.equal(drops[1].length, 0);
  g.unknown("String", "types");
  g.one("g", "a::g");
  g.one("c", "a::c");
  g.one("s", "a::s");
  // A glob leads to the module that it is of, never to a function `a`.
  g.one("super::*", "a", "imports");
  g.one("crate::a::*", "a", "imports");
  assert.deepEqual(
    g.targets("restricted").map((ts) => ts.map((s) => s.identity)),
    [["a::restricted"], []],
  );
  const shadow = await graph(
    lib(
      `mod a{pub fn f(){}}mod b{pub fn f(){}}mod c{use crate::a::*;use crate::b::f;fn run(){f();}}mod d{use crate::a::*;fn f(){}fn run(){f();}}`,
    ),
  );
  assert.deepEqual(
    shadow.targets("f").map((ts) => ts[0].identity),
    ["b::f", "d::f"],
  );
  const hidden = await graph(
    lib(
      `mod a{pub fn f(){}}mod b{use crate::a::f;}mod c{use crate::b::*;fn run(){f();}}`,
    ),
  );
  hidden.unknown("f");
});
test("glob reexports compose and cycles terminate", async () => {
  const g = await graph(
    lib(
      `mod a{pub struct X;pub fn f(){}}mod facade{pub use crate::a::*;}mod facade2{pub use crate::facade::*;}mod user{use crate::facade2::*;use super::facade2::X;fn run(x:X){f();}}`,
    ),
  );
  g.one("X", "a::X", "types");
  g.one("f", "a::f");
  const cycle = await graph(
    lib(
      `mod a{pub use crate::b::*;pub fn f(){}}mod b{pub use crate::a::*;}mod user{use crate::b::*;fn run(){f();unknown();}}`,
    ),
  );
  cycle.one("f", "a::f");
  cycle.unknown("unknown");
  const ambiguous = await graph(
    lib(
      `mod a{pub fn f(){}}mod b{pub fn f(){}}mod facade{pub use crate::a::*;pub use crate::b::*;}use facade::*;fn run(){f();}`,
    ),
  );
  assert.equal(ambiguous.targets("f")[0].length, 2);
});
test("conditional patterns bind only within their actual regions", async () => {
  const g = await graph(
    lib(
      `fn f(){}fn run(x:Option<fn()>){if let Some(f)=x{f();}else{f();}f();while let Some(f)=x{f();}f();let Some(f)=x else{f();return;};f();}fn arms(x:Option<fn()>){match x{Some(f)=>f(),None=>f()};f();}`,
    ),
  );
  assert.deepEqual(
    g.targets("f").map((ts) => ts.map((s) => s.identity)),
    [
      ["run"],
      ["f"],
      ["f"],
      ["run"],
      ["f"],
      ["f"],
      ["run"],
      ["arms"],
      ["f"],
      ["f"],
    ],
  );
});
test("macro_export has public visibility", async () => {
  const g = await graph(
    lib(
      `#[macro_export]macro_rules! public_macro{()=>{}}macro_rules! private_macro{()=>{}}fn f(){public_macro!();private_macro!();}`,
    ),
  );
  assert.equal(
    g.symbols.find((s) => s.name === "public_macro").data.visibility,
    "pub",
  );
  assert.equal(
    g.symbols.find((s) => s.name === "private_macro").data.visibility,
    "private",
  );
  g.one("public_macro", "public_macro", "macros");
  g.one("private_macro", "private_macro", "macros");
});

test("a struct literal in a match guard uses the type namespace", async () => {
  for (const glob of [false, true]) {
    // rustc exits 1: the guard constructs the braced S, not the tuple constructor.
    const prefix = glob
      ? "mod glob{pub struct S(pub u16);}use glob::*;pub struct S{pub x:u8}"
      : "pub struct S(pub u16);";
    const local = glob ? "" : "struct S{x:u8}";
    const g = await graph(
      lib(
        `${prefix}fn run()->u8{${local}let o=Some(1u8);match o{Some(v) if (S{x:v}).x==1=>1,_=>2}}`,
      ),
    );
    picked(g, "S", "types", "struct", glob ? "S" : "run::S");
    assert.equal(
      g.links.some((l) => l.kind === "patterns" && l.targetName === "S"),
      false,
    );
  }
});
const typeSites = [
  ["parameter", "fn run(_:X){}"],
  ["return", "fn run()->X{3}"],
  ["let annotation", "fn run(){let _:X=3;}"],
  ["cast", "fn run(){let _=3u8 as X;}"],
  ["alias rhs", "type Y=X;"],
  ["const annotation", "const Y:X=3;"],
  ["static annotation", "static Y:X=3;"],
  ["struct field", "struct Y{v:X}"],
  ["tuple field", "struct Y(X);"],
  ["enum field", "enum Y{V(X),W{v:X}}"],
  ["reference", "fn run(_: &X){}"],
  ["slice", "fn run(_: &[X]){}"],
  ["array", "fn run(_: [X;1]){}"],
  ["tuple", "fn run(_: (X,)){}"],
  ["function type", "type Y=fn(X)->X;"],
  ["generic argument", "struct Y<T>(T);fn run(_:Y<X>){}"],
  ["turbofish argument", "fn take<T>(){}fn run(){take::<X>();}"],
];
test("every type position reads the type namespace, beside a same-named const", async () => {
  // rustc accepts every case: X in the type position is u16; value X is u8 (9).
  for (const [, body] of typeSites) {
    const g = await graph(
      lib(
        `#![allow(non_upper_case_globals)]type X=u16;const X:u8=9;${body}fn value()->u8{X}`,
      ),
    );
    picked(g, "X", "types", "type", "X");
    picked(g, "X", "values", "const", "X");
  }
});
test("macro invocation has its own namespace", async () => {
  // rustc prints 3 9: macro X!, type X and const X are independent bindings.
  const g = await graph(
    lib(
      "macro_rules! X{()=>{3u8}}type X=u16;#[allow(non_upper_case_globals)]const X:u8=9;fn run(){let _:X=0;let _=X;let _=X!();}",
    ),
  );
  picked(g, "X", "types", "type", "X");
  picked(g, "X", "values", "const", "X");
  picked(g, "X", "macros", "macro", "X");
});
const broken =
  'pub fn drop(_:Vec<u8>)->u8{fn gap()->u8{1}gap::<>()}pub fn format(_:std::fmt::Arguments<\'_>)->String{fn gap()->u8{1}gap::<>();String::from("outer")}';
const shadows = [
  [
    "block std drop",
    "mod broken;mod user{use crate::broken::drop;pub fn run()->u8{use std::mem::drop;let v=vec![1u8];let unit:()=drop(v);let _=unit;7}}",
    "drop",
  ],
  [
    "block std module alias",
    'mod broken;fn run()->String{use std::fmt as broken;let s:String=broken::format(format_args!("{}",5));s}',
    "broken::format",
  ],
  [
    "block external glob",
    "mod broken;mod user{use crate::broken::drop;pub fn run()->u8{use std::mem::*;let unit:()=drop(vec![1u8]);let _=unit;7}}",
    "drop",
  ],
  [
    "opaque block item macro",
    "mod broken;use broken::drop;macro_rules! local{()=>{fn drop(_:Vec<u8>)->u8{11}}}fn run()->u8{local!();drop(vec![1u8])}",
    "drop",
  ],
];
test("a possible inner shadow keeps an unreadable outer file from being the cause", async () => {
  for (const [, source, name] of shadows) {
    // rustc: drop variants print 7, alias prints 5, local macro prints 11. Grammar-gap file is valid Rust.
    const g = await graph({ "src/lib.rs": source, "src/broken.rs": broken });
    g.unknown(name);
    noCause(g, name);
    const l = g.links.find((l) => l.kind === "calls" && l.targetName === name);
    assert.match(l.data.uncertainty, /failed-file-unseen-declarations/);
    const fixed = await graph({
      "src/lib.rs": source,
      "src/broken.rs": broken.replaceAll("gap::<>()", "gap()"),
    });
    noCause(fixed, name);
  }
});
test("an unclassified callee expression cannot prove a definite link", async () => {
  // rustc prints 3; parenthesized callee propagation is not proved by this fallback.
  const g = await graph(lib("fn f()->u8{3}fn run()->u8{(f)()}"));
  g.unknown("(f)");
  assert.equal(
    g.links.find((l) => l.targetName === "(f)" && l.kind === "calls").data
      .uncertainty,
    "namespace-position-unverified",
  );
});

test("let-chain bindings mask outer receivers in later conditions only", async () => {
  // rustc edition 2024: B::f returns u16 in both chains; before/after use A::f.
  const g = await graph(
    lib(`struct A; impl A {fn f(self)->u8{1}} struct B; impl B {fn f(self)->u16{2}}
    fn r(a:A,o:Option<B>){a.f(); if let Some(a)=o && let x=a.f() && x==2u16 {} a.f();}
    fn s(a:A,o:Option<B>){while let Some(a)=o && a.f()==2u16 {} a.f();}`),
  );
  // The chain's `a` is `Some(a)` of `Option<B>`.
  assert.deepEqual(
    g.targets("a.f").map((ts) => ts.map((s) => s.identity)),
    [["impl A::f"], ["impl B::f"], ["impl A::f"], ["impl B::f"], ["impl A::f"]],
  );
});
test("binding scopes cover guards closures labels loops and let-else", async () => {
  // Rust Reference names/scopes: patterns bind in arm guards/body, closure body,
  // for body, labelled block after let; let-else is bound after, not in else.
  const g = await graph(
    lib(`fn f(){} struct S{f:fn()} fn r(s:S,o:Option<S>){
    match o { Some(S{f}) if {f();true} => {f();}, _=>{f();} }
    let c=|S{f}:S|{f();}; f(); 'block:{let S{f}=s;f();} f();
    for S{f} in [] {f();} f();
    let Some(S{f})=o else {f();return;}; f();
  }`),
  );
  assert.deepEqual(
    g.targets("f").map((ts) => ts.map((s) => s.identity).join()),
    ["r", "r", "f", "r", "f", "r", "f", "r", "f", "f", "r"],
  );
});
test("nested or patterns and if-let match guards bind within the arm", async () => {
  // rustc: match guard pattern a masks the outer A (both are `A` here, the
  // inner one from `Some(a)` of `Option<A>`); or-pattern f is callable binding.
  const g = await graph(
    lib(
      "struct A;impl A{fn f(self){}}fn f(){} fn r(a:A,o:Option<Option<A>>){match o{Some(x) if let Some(a)=x && {a.f();true}=>{a.f();},_=>{a.f();}} match Ok::<_,(fn(),)>((f as fn(),)){Ok((f,))|Err((f,))=>{f();}}}",
    ),
  );
  assert.equal(g.files[0].result.status, "clean");
  assert.deepEqual(
    g.targets("a.f").map((t) => t.length),
    [1, 1, 1],
  );
  g.one("f", "r");
});

test("a #[path] module inside a block resolves from its ancestor block's position", async () => {
  // Native rustc and cargo print 16; the decoy file returns 8 and is never loaded.
  const cases = JSON.parse(
    await readFile(
      new URL(
        "./fixtures/graph-rust/ancestor-block-path-cases.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const c of cases) {
    const g = await graph(c.files);
    const links = g.links.filter(
      (l) =>
        l.file === c.sourceFile &&
        ((l.kind === "modules" && l.targetName === "m") ||
          (l.kind === "calls" &&
            (l.targetName.endsWith("m::f") ||
              (c.alias && l.targetName === "f"))) ||
          (c.alias && l.kind === "imports" && l.targetName === "inl::m::f")),
    );
    assert.ok(
      links.some((l) => l.kind === "calls"),
      c.name,
    );
    for (const l of links) {
      const d = g.decisions.find((d) => d.linkId === l.id);
      const fileOf = (id) => g.symbols.find((s) => s.id === id)?.file;
      if (c.definite) assert.equal(fileOf(d?.targetId), c.target, c.name);
      else {
        assert.equal(d?.targetId, undefined, c.name);
        assert.equal(d?.candidateIds, undefined, c.name);
        assert.equal(l.data.cause, undefined, c.name);
        assert.ok((l.data.targets ?? []).some((id) => fileOf(id) === c.target));
      }
    }
  }
});
