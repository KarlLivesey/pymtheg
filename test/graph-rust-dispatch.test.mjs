// SPDX-License-Identifier: MIT
// Method, trait and impl dispatch: a call is definite only when the impl that answers it is proven; otherwise the possible targets stay listed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, lib } from "./rust-graph-harness.ts";

test("shared receiver cannot select a mutable inherent method", async () => {
  const g = await graph(
    lib(
      `struct A; impl A { fn f(&mut self){} fn read(&self){} } trait T {fn f(&self);} impl T for A {fn f(&self){}} fn run(x:&A){x.f();x.read();} fn yes(x:&mut A){x.f();}`,
    ),
  );
  const targets = g.targets("x.f");
  assert.equal(targets[0].length, 0);
  assert.equal(targets[1][0].identity, "impl A::f");
  g.one("x.read", "impl A::read");
});
test("concrete generic impls must match the receiver arguments", async () => {
  const g = await graph(
    lib(
      `struct Foo<T>(T); trait Speak {fn f(&self);} impl Foo<u8>{fn f(&self){}} impl Speak for Foo<String>{fn f(&self){}} fn no(x:Foo<String>){x.f();} fn yes(x:Foo<u8>){x.f();}`,
    ),
  );
  const ts = g.targets("x.f");
  assert.equal(ts[0].length, 0);
  assert.equal(ts[1].length, 0);
  assert.ok(g.would("x.f")[1].some((s) => s.identity === "impl Foo<u8>::f"));
  const a = await graph(
    lib(
      `struct Foo<T>(T); impl<T> Foo<T>{fn f(&self){}} impl Foo<u8>{fn f(&self){}} fn run(x:Foo<u8>){x.f();}`,
    ),
  );
  assert.equal(a.would("x.f")[0].length, 2);
  // A method's own bounds never drop it: rustc selects it, then reports E0277.
  const own = await graph(
    lib(
      `struct S;struct W<T>(T);trait Tr{fn f(&self,r:u8);fn g(&self);}impl Tr for S{fn f(&self,r:u8){}fn g(&self){}}impl<T>Tr for W<T>{fn f(&self,r:u8){}fn g(&self){}}impl S{fn f<R:Copy>(&self,r:R){}}impl<T>W<T>{fn g(&self)where T:Copy{}}fn run(x:&S,w:&W<u8>){x.f(1u8);w.g();}`,
    ),
  );
  own.one("x.f", "impl S::f");
  own.one("w.g", "impl<T> W<T>::g");
  // Another impl's own bound proves the method impl's bound; without it the
  // trait method may answer.
  const env = await graph(
    lib(
      `trait B{}struct W<T>(T);trait Tr{fn f(&self);fn g(&self);}impl<T>Tr for W<T>{fn f(&self){}fn g(&self){}}impl<T:B>W<T>{fn f(&self){}fn g(&self){}}impl<U>W<U>where U:B{fn run(&self){self.f();}}impl<T>W<T>{fn no(&self){self.g();}}`,
    ),
  );
  env.one("self.f", "impl<T:B> W<T>::f");
  env.unknown("self.g");
});
test("candidates include trait defaults as well as overrides", async () => {
  const g = await graph(
    lib(
      `struct A; mod traits {pub trait T{fn f(&self){}} pub trait U{fn f(&self);} pub trait V{fn f(&self);}} impl traits::T for A{} impl traits::U for A{fn f(&self){}} impl traits::V for A{fn f(&self){}} use traits::T; fn run(x:A){x.f();}`,
    ),
  );
  g.unknown("x.f");
  const ts = g.would("x.f")[0];
  assert.deepEqual(ts.map((s) => s.identity).sort(), [
    "impl traits::U for A::f",
    "impl traits::V for A::f",
    "traits::T::f",
  ]);
});
test("a single trait impl never proves dispatch; a path call through it is static; two associated choices are candidates", async () => {
  // `A::f()` with no inherent `f` searches the traits in scope; one
  // applicable impl of one checkout trait in scope is the call (E0034 for two).
  const g = await graph(
    lib(
      `struct A; trait Tr{fn m(&self);fn f();} impl Tr for A{fn m(&self){}fn f(){}} trait Gen<T>{fn g(t:T);} impl Gen<u8> for A{fn g(t:u8){}} fn run(x:A){x.m();A::f();A::g(1u8);}`,
    ),
  );
  g.unknown("x.m");
  g.one("A::f", "impl Tr for A::f");
  g.unknown("A::g");
  const a = await graph(
    lib(
      `struct A;trait T{fn f();}trait U{fn f();}impl T for A{fn f(){}}impl U for A{fn f(){}}fn run(){A::f();}`,
    ),
  );
  assert.deepEqual(
    a
      .would("A::f")[0]
      .map((s) => s.identity)
      .sort(),
    ["impl T for A::f", "impl U for A::f"],
  );
});
test("a std trait's associated function through a checkout type path", async () => {
  // No inherent `f` and one std trait in scope: a written impl is the call,
  // a std derive links the trait item, and a generic trait's impl is the one
  // whose parameter is the argument's type (E0119 keeps others out). An
  // import whose type namespace is settled brings no unknown trait, beside a
  // macro its module expands.
  const g = await graph(
    lib(
      `mod util { pub struct Thing { pub n: u8 } generate!(); } use util::Thing;
#[derive(Default)] struct Cfg; struct W; impl Default for W { fn default() -> Self { W } }
struct One(u8); impl From<u8> for One { fn from(n: u8) -> Self { One(n) } } impl From<&str> for One { fn from(_s: &str) -> Self { One(0) } }
fn run(small: u8, wide: u16, _t: Thing) { let _ = Cfg::default(); let _ = W::default(); let _ = One::from(small); let _ = One::from("a"); let _ = One::from(wide); }`,
    ),
  );
  assert.deepEqual(
    g.library("calls", "Cfg::default").map((t) => t?.symbol),
    ["default::Default::default"],
  );
  g.one("W::default", "impl Default for W::default");
  // An impl of a foreign trait in another crate has a self type local to
  // that crate (E0117), even when a macro makes it unknown.
  const crates = await graph(
    {
      "src/lib.rs": `#[derive(Default)] pub struct Req; pub fn run() { let _ = Req::default(); }`,
      "files/src/lib.rs": `macro_rules! make { ($n:ident) => { pub struct $n; }; } make!(Flags); impl Default for Flags { fn default() -> Self { Flags } }`,
    },
    {
      "Cargo.toml":
        '[package]\nname="app"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nfiles={path="files"}\n[workspace]\nmembers=["files"]\n',
      "files/Cargo.toml":
        '[package]\nname="files"\nversion="0.1.0"\nedition="2021"\n',
    },
  );
  assert.deepEqual(
    crates.library("calls", "Req::default").map((t) => t?.symbol),
    ["default::Default::default"],
  );
  assert.deepEqual(
    g.targets("One::from").map((ts) => ts.map((t) => t.identity)),
    [["impl From<u8> for One::from"], ["impl From<&str> for One::from"], []],
  );
});
test("unknown trait defaults cannot be omitted from a candidate set", async () => {
  const g = await graph(
    lib(
      `struct A; trait U{fn f(&self);}trait V{fn f(&self);}impl external::T for A{}impl U for A{fn f(&self){}}impl V for A{fn f(&self){}}fn run(x:A){x.f();}`,
    ),
  );
  g.unknown("x.f");
});
test("exact first probe beats reference trait impls", async () => {
  const g = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}trait T{fn f(self);}impl T for &A{fn f(self){}}fn run(x:&A){x.f();}`,
    ),
  );
  g.one("x.f", "impl A::f"); // Exact first probe wins over the reference trait.
});
test("blanket impls cannot disappear from method choices", async () => {
  for (const target of ["T", "&T", "&mut T"]) {
    const g = await graph(
      lib(
        `struct A;impl A{fn f(&self){}}trait Tr{fn f(self){}}impl<T> Tr for ${target} {}fn run(a:A){a.f();}`,
      ),
    );
    g.unknown("a.f");
  }
  const defaults = await graph(
    lib(
      `struct A;mod tr{pub trait T{fn f(self){}}pub trait U{fn f(&self){}}pub trait V{fn f(&self){}}}impl<X> tr::T for X{}impl tr::U for A{}impl tr::V for A{}use tr::T;fn run(a:A){a.f();}`,
    ),
  );
  defaults.unknown("a.f");
  const other = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}trait Tr{fn other(self){}}impl<T> Tr for T{}fn run(a:A){a.f();}`,
    ),
  );
  other.one("a.f", "impl A::f");
  const bounded = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}trait Tr{fn f(self){}}impl<T:Copy> Tr for T{}fn run(a:A){a.f();}`,
    ),
  );
  bounded.unknown("a.f");
});
test("lifetimes never select between impls", async () => {
  const g = await graph(
    lib(
      `struct A<'a>(&'a u8);impl<'a>A<'a>{fn new(){}fn f(&self){}}fn run(x:A<'_>){A::new();x.f();}`,
    ),
  );
  g.one("A::new", "impl<'a> A<'a>::new");
  g.one("x.f", "impl<'a> A<'a>::f");
  const generic = await graph(
    lib(`struct A<T>(T);impl<T>A<T>{fn new(){}}fn run(){A::new();}`),
  );
  generic.one("A::new", "impl<T> A<T>::new");
});
test("equal impl identity text does not merge their members", async () => {
  const g = await graph(
    lib(
      `struct W<T>(T);impl<T>W<T>{fn f(&self){}fn run(&self){self.f();}}impl<T>W<T>where T:Copy{fn other(&self){}}`,
    ),
  );
  g.one("self.f", "impl<T> W<T>::f");
  const impls = g.symbols.filter((s) => s.kind === "impl");
  assert.equal(impls.length, 2);
  assert.equal(impls[0].identity, impls[1].identity);
  assert.notEqual(impls[0].id, impls[1].id);
  const separate = await graph(
    lib(
      `struct W<T>(T);impl<T>W<T>{fn f(&self){}}impl<T>W<T>where T:Copy{fn run(&self){self.f();}}`,
    ),
  );
  separate.one("self.f", "impl<T> W<T>::f");
});
test("alias receivers do not omit the underlying type's trait methods", async () => {
  const g = await graph(
    lib(
      `struct A;type Alias=A;impl Alias{fn f(&self){}}trait Tr{fn f(self);}impl Tr for A{fn f(self){}}fn run(x:Alias){x.f();}`,
    ),
  );
  assert.equal(g.would("x.f")[0].length, 2);
});

test("every structural binding masks a free call", async () => {
  for (const [pattern, expr] of [
    ["S{f}", "s"],
    ["S{ref f}", "s"],
    ["S{mut f}", "s"],
    ["S{ref mut f}", "s"],
    ["S{f:f}", "s"],
    ["S{f:ref mut f}", "s"],
    ["f @ _", "s"],
    ["(f,_)", "s"],
    ["[f,..]", "s"],
    ["Some(f)", "s"],
    ["(S{f}|S{f})", "s"], // an or-pattern binds f in every alternative (E0408)
  ]) {
    const g = await graph(
      lib(`fn f(){}struct S{f:fn()}fn run(${pattern}:S){f();}`),
    );
    g.one("f", "run");
    const l = await graph(
      lib(`fn f(){}struct S{f:fn()}fn run(s:S){let ${pattern}=${expr};f();}`),
    );
    l.one("f", "run");
  }
  for (const body of [
    "let c=|S{f}|f();",
    "if let S{f}=s{f();}",
    "while let S{f}=s{f();}",
    "let S{f}=s else{return;};f();",
    "match s{S{f}=>f()}",
    "for S{f} in xs{f();}",
  ])
    (await graph(lib(`fn f(){}struct S{f:fn()}fn run(s:S){${body}}`))).one(
      "f",
      "run",
    );
  const clean = await graph(
    lib(`fn f(){}struct S{f:fn()}fn run(s:S){if let S{f}=s{}else{f();}f();}`),
  );
  clean.one("f", "f");
});
test("opaque statement macros invalidate binding evidence in order", async () => {
  const g = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}fn run(a:A){a.f();m!(a);a.f();let a:A=A;a.f();}`,
    ),
  );
  const t = g.targets("a.f");
  assert.equal(t[0].length, 0);
  assert.equal(g.would("a.f")[0].length, 1);
  assert.equal(t[1].length, 0);
  assert.equal(t[2].length, 0);
  assert.equal(g.would("a.f")[2].length, 1);
  const other = await graph(
    lib(`struct A;impl A{fn f(&self){}}fn run(a:A){m!(other);a.f();}`),
  );
  other.unverified("a.f", "impl A::f");
  const self = await graph(
    lib(`struct A;impl A{fn f(&self){}fn run(&self){m!(self);self.f();}}`),
  );
  self.one("self.f", "impl A::f"); // self has an immutable signature type; first probe wins.
});
test("fully generic inherent impls apply to all instantiations", async () => {
  for (const impl of [
    "impl<T>W<T>",
    "impl<T:Copy>W<T>",
    "impl<T>W<T>where T:Copy",
  ]) {
    const g = await graph(
      lib(
        `struct W<T>(T);${impl}{fn new(t:T)->Self{W(t)}fn get(&self)->&T{&self.0}}fn run(x:W<u8>){W::new(1);x.get();}`,
      ),
    );
    g.one(
      "W::new",
      `${impl.includes("Copy>") ? "impl<T:Copy>" : "impl<T>"} W<T>::new`,
    );
    // A bounded impl's method is the probe's only candidate here: a failed
    // bound would leave no other method, so compiling code selects it.
    g.one(
      "x.get",
      `${impl.includes("Copy>") ? "impl<T:Copy>" : "impl<T>"} W<T>::get`,
    );
  }
  for (const specialised of ["impl<T>W<Vec<T>>", "impl W<u8>"]) {
    const g = await graph(
      lib(
        `struct W<T>(T);${specialised}{fn get(&self){}}fn run(x:W<String>){x.get();}`,
      ),
    );
    g.unknown("x.get");
  }
  const repeat = await graph(
    lib(
      `struct W<A,B>(A,B);impl<T>W<T,T>{fn get(&self){}}fn run(x:W<u8,String>){x.get();}`,
    ),
  );
  repeat.unknown("x.get");
});
test("unit values are links in expression positions", async () => {
  const g = await graph(
    lib(
      `struct Unit;enum E{Single,Other}impl E{fn f()->Self{Self::Single}}fn run()->E{let a=Unit;let b=E::Other;E::Single}`,
    ),
  );
  g.one("Unit", "Unit", "values");
  g.one("Self::Single", "E::Single", "values");
  g.one("E::Other", "E::Other", "values");
  g.one("E::Single", "E::Single", "values");
  const shadow = await graph(lib(`struct Unit;fn run(Unit:u8){let x=Unit;}`));
  shadow.unknown("Unit", "values");
  const named = await graph(lib(`enum E{Named{x:u8}}fn r(){let _x=E::Named;}`));
  named.unknown("E::Named", "values");
});

test("first probe inherent beats ALL unseen alternatives", async () => {
  for (const [binding, receiver, mut] of [
    ["A", "self", ""],
    ["&A", "&self", ""],
    ["&mut A", "&mut self", ""],
  ]) {
    for (const source of [
      "#[derive(Custom)]struct A;",
      "#[make::generate]struct A;",
      "struct A;imp!(A);",
      "struct A;trait Tr:Sized{fn f(self){}}impl<T>Tr for T{}",
    ]) {
      const g = await graph(
        lib(
          `${source}impl A{fn f(${receiver}){} fn own(${receiver}){self.f();}}fn r(${mut}a:${binding}){a.f();}`,
        ),
      );
      if (source.startsWith("#[make::generate]")) {
        g.unverified("a.f", "impl A::f");
        g.unverified("self.f", "impl A::f");
      } else {
        g.one("a.f", "impl A::f");
        g.one("self.f", "impl A::f");
      }
    }
  }
  const g = await graph(
    lib(`struct A;impl A{fn clone(&self){}}fn r(a:&A){a.clone();}`),
  );
  g.one("a.clone", "impl A::clone");
  const standard = await graph(
    lib(`struct A;impl A{fn into(self)->u8{1}}fn r(a:A){a.into();}`),
  );
  standard.one("a.into", "impl A::into");
  const later = await graph(
    lib(`#[derive(Custom)]struct A;impl A{fn f(&self){}}fn r(a:A){a.f();}`),
  );
  later.unknown("a.f");
});
test("candidate completeness and crate boundaries", async () => {
  const source = `pub struct A;trait U{fn f(&self){}}trait V{fn f(&self){}}impl U for A{}impl V for A{}fn r(a:A){a.f();}`;
  const clean = await graph(lib(source));
  assert.equal(clean.would("a.f")[0].length, 2);
  const opaque = await graph(lib(`#[make::generate]${source}`));
  opaque.unknown("a.f");
  assert.equal(
    opaque.links.find((l) => l.targetName === "a.f").data.targets.length,
    2,
  );
  const swallowed = await graph({
    "src/lib.rs": `mod d;${source}`,
    "src/d.rs": "impl crate::T2 for crate::A { impl crate::U for crate::A {}",
  });
  swallowed.unknown("a.f");
  const unrelated = await graph(
    { "src/lib.rs": source, "other/src/lib.rs": "pub struct Broken<" },
    {
      "Cargo.toml": '[package]\nedition="2024"\nname="app"',
      "other/Cargo.toml": '[package]\nedition="2024"\nname="other"',
    },
  );
  assert.equal(unrelated.would("a.f")[0].length, 2);
  const d = await graph({
    "src/lib.rs":
      "mod good;mod broken;mod mid{pub use crate::broken::*;}fn r(){mid::f();}",
    "src/good.rs": "pub fn f(){}",
    "src/broken.rs": "pub use crate::good::*;pub fn f(",
  });
  d.unknown("mid::f");
});

test("hidden standard and custom generated trait methods never prove later probes", async () => {
  for (const [prefix, method, args, receiver] of [
    [
      "#[derive(PartialEq,Eq)]struct A;",
      "assert_receiver_is_total_eq",
      "",
      "A",
    ],
    ["#[derive(Clone)]struct A;", "clone_into", "_t:&mut A", "A"],
    [
      "struct A;impl Clone for A{fn clone(&self)->Self{A}}",
      "clone_into",
      "_t:&mut A",
      "A",
    ],
    ["use std::ops::Deref;struct A;", "deref", "", "&mut A"],
    [
      "use std::fmt::Pointer;struct A;",
      "fmt",
      "_f:&mut std::fmt::Formatter",
      "&mut A",
    ],
    ["use pm::Debug;#[derive(Debug)]struct A;", "f", "", "A"],
    ["use proc::Clone;#[derive(Clone)]struct A;", "f", "", "A"],
  ]) {
    const params = args ? "," + args : "";
    const supplied = args ? ",t:&mut A" : "";
    const call = args ? "t" : "";
    const mutable = ["deref", "fmt"].includes(method) ? "&self" : "&mut self";
    const g = await graph(
      lib(
        `${prefix}impl A{fn ${method}(${mutable}${params}){}}fn r(mut a:${receiver}${supplied}){a.${method}(${call});}`,
      ),
    );
    g.unverified(`a.${method}`, `impl A::${method}`);
  }
  for (const attribute of ["#[pm::gen(A)]", "#[proc::add]"]) {
    const g = await graph(
      lib(
        `struct A;${attribute}impl A{fn f(&self){}}fn r(a:A){a.f();}fn first(a:&A){a.f();}`,
      ),
    );
    assert.deepEqual(
      g.targets("a.f").map((t) => t.map((s) => s.identity)),
      [[], []],
    );
    assert.ok(
      g.would("a.f").every((ts) => ts.some((s) => s.identity === "impl A::f")),
    );
  }
});
test("first probes alone prove dot calls; trait and cfg choices never close", async () => {
  for (const [param, recv] of [
    ["A", "self"],
    ["&A", "&self"],
    ["&mut A", "&mut self"],
  ]) {
    const g = await graph(
      lib(
        `struct A;impl A{fn f(${recv}){}}trait Tr{fn f(self){}}impl<T>Tr for T{}fn r(a:${param}){a.f();}`,
      ),
    );
    g.one("a.f", "impl A::f");
  }
  const later = await graph(
    lib(`struct A;impl A{fn f(&self){}}fn r(a:A){a.f();}`),
  );
  // C-10: the autoref step is definite when no trait candidate can precede it.
  later.one("a.f", "impl A::f");
  // A checkout trait's method competes only where the trait is in scope.
  const scoped = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}mod t{pub trait Tr{fn f(self);}}impl t::Tr for A{fn f(self){}}fn r(a:A){a.f();}mod u{use super::t::Tr;fn r(b:super::A){b.f();}}`,
    ),
  );
  scoped.one("a.f", "impl A::f");
  assert.ok(
    !scoped
      .targets("b.f")
      .flat()
      .some((s) => s.identity === "impl A::f"),
  );
  const trait = await graph(
    lib(`struct A;trait Tr{fn f(&self){}}impl Tr for A{}fn r(a:&A){a.f();}`),
  );
  trait.unverified("a.f", "Tr::f");
  assert.equal(
    trait.links.find((l) => l.targetName === "a.f").data.uncertainty,
    "trait-dispatch",
  );
  const unknown = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}impl missing::Tr for missing::Type{fn f(self){}}fn r(a:A){a.f();}`,
    ),
  );
  unknown.unverified("a.f", "impl A::f");
  unknown.unverified("a.f", "impl missing::Tr for missing::Type::f");
  const inherent = await graph(
    lib(
      `struct A;impl A{fn f(&self){}}impl missing::Type{fn f(&self){}}fn r(a:&A){a.f();A::f(&a);}`,
    ),
  );
  inherent.unknown("a.f");
  inherent.unknown("A::f");
  assert.equal(inherent.would("a.f")[0].length, 2);
  // A type parameter's bound traits (and supertraits) are its first-step
  // candidates; a later step or a name in two bounds stays open.
  const bound = await graph(
    lib(
      `trait B{fn b(&self);}trait V:B{fn v(&self);fn l(&self);}trait O{fn o(&self);}trait P{fn o(&self);}fn r<T:V>(t:&T){t.v();t.b();}fn s<T>(t:T)where T:V{t.l();}fn u<T:O+P>(t:&T){t.o();}`,
    ),
  );
  bound.one("t.v", "V::v");
  bound.one("t.b", "B::b");
  bound.unknown("t.l");
  bound.unknown("t.o");
  // A type's own written impl is what a method call on it reaches; what the
  // impl leaves to the trait, or a derive writes, is the trait's.
  const own = await graph(
    lib(
      `pub struct H;impl Clone for H{fn clone(&self)->H{H}}impl Iterator for H{type Item=u8;fn next(&mut self)->Option<u8>{None}}#[derive(Clone)]pub struct D;fn c(h:&mut H,d:&D){h.clone();h.next();h.count();d.clone();}`,
    ),
  );
  own.one("h.clone", "impl Clone for H::clone");
  own.one("h.next", "impl Iterator for H::next");
  // Through a pointer that `self` is, that has the method too.
  const held = await graph(
    lib(
      `use std::sync::Arc;struct H;impl Clone for H{fn clone(&self)->H{H}}impl H{fn a(self:&Arc<Self>){self.clone();}}`,
    ),
  );
  assert.equal(
    held.library("calls", "self.clone")[0]?.symbol,
    "clone::Clone::clone",
  );
  assert.deepEqual(
    ["h.count", "d.clone"].map((n) => own.library("calls", n)[0]?.symbol),
    ["iter::Iterator::count", "clone::Clone::clone"],
  );
  // The same for std bound traits, beside a checkout `clone` in scope.
  const std = await graph(
    lib(
      `struct X;impl Clone for X{fn clone(&self)->X{X}}fn c<T:Copy>(t:&T)->T{t.clone()}fn i<S:Into<String>>(s:S)->String{s.into()}fn o<T:Clone>(t:T)->T{t.clone()}fn a<T:AsRef<str>>(t:T)->usize{t.as_ref().len()}`,
    ),
  );
  assert.deepEqual(
    ["t.clone", "s.into"].map((n) => std.library("calls", n)[0]?.symbol),
    ["clone::Clone::clone", "convert::Into::into"],
  );
  // An owned `T` reaches `&self` at the autoref step: no trait method in
  // scope takes `T` by value first.
  assert.equal(
    std.library("calls", "t.as_ref")[0]?.symbol,
    "convert::AsRef::as_ref",
  );
});

test("inaccessible inherent methods cannot prove dot or path calls", async () => {
  // rustc: all three return u16 from Tr, not the inaccessible inherent u8 methods.
  const g = await graph(
    lib(`mod m { pub struct A; impl A { fn f(self)->u8{1} fn g(&self)->u8{1} }
    pub trait Tr { fn f(self)->u16; fn g(&self)->u16; }
    impl Tr for A { fn f(self)->u16{2} fn g(&self)->u16{2} } }
    use m::Tr; fn run(a:m::A,b:&m::A) {a.f(); b.g();} fn path(a:m::A){ m::A::f(a); }`),
  );
  for (const name of ["a.f", "b.g", "m::A::f"]) {
    g.unknown(name);
    const method = name === "b.g" ? "g" : "f";
    for (const ts of g.would(name)) {
      assert.ok(ts.some((s) => s.identity === `m::impl Tr for A::${method}`));
      assert.ok(!ts.some((s) => s.identity === `m::impl A::${method}`));
    }
  }
});
test("restricted-visibility inherent methods are accessible where the restriction allows", async () => {
  // rustc: these methods return u8; the restriction permits the crate root.
  for (const visibility of ["pub(crate)", "pub(super)", "pub(in crate)"]) {
    const g = await graph(
      lib(
        `mod m { pub struct A; impl A { ${visibility} fn f(self)->u8{1} } } fn run(a:m::A) {a.f();m::A::f(a);} `,
      ),
    );
    g.one("a.f", "m::impl A::f");
    g.one("m::A::f", "m::impl A::f");
  }
});
test("private inherent members are visible in descendant modules and Self paths", async () => {
  // rustc: private members are accessible to descendants of their defining module.
  const g = await graph(
    lib(
      `mod m { pub struct A; impl A { fn f(self){} fn run(self){ Self::f(self); } } mod child { fn r(a:super::A){a.f();super::A::f(a);} } }`,
    ),
  );
  g.one("a.f", "m::impl A::f");
  g.one("Self::f", "m::impl A::f");
});
test("enum variant paths respect private modules and public reexports", async () => {
  // rustc rejects a::hidden::E::V as private; a::E::V is valid through reexport.
  const g = await graph(
    lib(
      "mod a{mod hidden{pub enum E{V}}pub use hidden::E;}fn r(){let _=a::hidden::E::V;let _=a::E::V;}",
    ),
  );
  g.unknown("a::hidden::E::V", "values");
  g.one("a::E::V", "a::hidden::E::V", "values");
});
