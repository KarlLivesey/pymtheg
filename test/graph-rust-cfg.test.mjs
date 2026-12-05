// SPDX-License-Identifier: MIT
// cfg alternatives and unreadable files: conditional or unseen code never yields a definite link it might not have.
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, lib, rust } from "./rust-graph-harness.mjs";

test("unknown cfg alternatives cannot vanish at the first probe or path", async () => {
  // rustc prints 1 without bounded and 2 with --cfg feature="bounded".
  for (const [first, second] of [
    ['#[cfg(not(feature="bounded"))]', '#[cfg(feature="bounded")]'],
    [
      '#[cfg_attr(feature="x",cfg(feature="bounded"))]',
      '#[cfg(feature="bounded")]',
    ],
    ["", '#[cfg(feature="bounded")]'],
  ]) {
    const g = await graph(
      lib(
        `struct W<T>(T);${first}impl<T>W<T>{fn f(&self){}fn new(){}}${second}impl<T:Copy>W<T>{fn f(&self){}fn new(){}}fn r(w:&W<u8>){w.f();W::<u8>::new();}`,
      ),
    );
    g.unknown("w.f");
    g.unknown("W::<u8>::new");
    for (const n of ["w.f", "W::<u8>::new"])
      assert.equal(
        g.links.find((l) => l.targetName === n).data.targets.length,
        2,
      );
  }
  const methods = await graph(
    lib(
      `struct W<T>(T);impl<T>W<T>{#[cfg(not(feature="x"))]fn f(&self){}#[cfg(feature="x")]fn f(&self)where T:Copy{}}fn r(w:&W<u8>){w.f();}`,
    ),
  );
  // Bounds on the METHOD require applicability evidence too; neither cfg is selected.
  methods.unknown("w.f");
  assert.equal(
    methods.links.find((l) => l.targetName === "w.f").data.targets.length,
    2,
  );
  const known = await graph(
    lib(
      `struct A;impl A{#[cfg(feature="x")]fn f(&self){}#[cfg(not(feature="x"))]fn f(&self){}}fn r(a:&A){a.f();}`,
    ),
  );
  known.unknown("a.f");
  assert.equal(known.would("a.f")[0].length, 2);
});
test("cfg namespace alternatives are merged rather than filtered to one view", async () => {
  for (const source of [
    `#[cfg(feature="x")]mod a{pub fn f(){}}#[cfg(not(feature="x"))]mod a{pub fn f(){}}fn r(){a::f();}`,
    `#[cfg(feature="x")]mod a{pub fn f(){}}#[cfg(not(feature="x"))]mod b{pub fn f(){}}#[cfg(feature="x")]use a::f;#[cfg(not(feature="x"))]use b::f;fn r(){f();}`,
    `#[cfg(feature="x")]mod a{pub fn f(){}}#[cfg(not(feature="x"))]mod b{pub fn f(){}}#[cfg(feature="x")]use a::*;#[cfg(not(feature="x"))]use b::*;fn r(){f();}`,
  ]) {
    const g = await graph(lib(source));
    const name = source.includes("a::f();") ? "a::f" : "f";
    assert.equal(g.targets(name)[0].length, 2, source);
  }
  const mods = await graph({
    "src/lib.rs": `#[cfg(feature="x")]#[path="a.rs"]mod m;#[cfg(not(feature="x"))]#[path="b.rs"]mod m;fn r(){m::f();}`,
    "src/a.rs": "pub fn f(){}",
    "src/b.rs": "pub fn f(){}",
  });
  assert.equal(mods.targets("m::f")[0].length, 2);
  const variants = await graph(
    lib(
      `#[cfg(feature="x")]enum E{Unit}#[cfg(not(feature="x"))]enum E{Unit}fn r(){let x=E::Unit;}`,
    ),
  );
  assert.equal(variants.targets("E::Unit", "values")[0].length, 2);
  const structs = await graph(
    lib(
      `#[cfg(feature="x")]struct S{x:u8}#[cfg(not(feature="x"))]struct S{x:u8}fn r(){let s=S{x:1};}`,
    ),
  );
  assert.equal(structs.targets("S", "types")[0].length, 2);
  const konst = await graph(
    lib(`struct A;impl A{const X:u8=1;fn r(){let x=Self::X;}}`),
  );
  konst.unknown("Self::X", "values"); // Associated const / qualified projection lookup remains unsupported, never guessed.
  const qualified = await graph(
    lib(
      `trait Tr{fn f();}struct A;impl Tr for A{fn f(){}}fn r(){<A as Tr>::f();}`,
    ),
  );
  qualified.unknown("<AasTr>::f");
});
test("cfg_attr module paths keep every layout alternative", async () => {
  const sources = {
    "src/lib.rs": `#[cfg_attr(feature="x",path="other.rs")]mod m;fn r(){m::f();}`,
    "src/m.rs": "pub fn f(){}",
    "src/other.rs": "pub fn f(){}",
  };
  const g = await graph(sources);
  assert.equal(g.targets("m::f")[0].length, 2);
  delete sources["src/other.rs"];
  const missing = await graph(sources);
  missing.unknown("m::f");
  assert.equal(
    missing.links.find((l) => l.targetName === "m::f").data.targets.length,
    1,
  );
});
function failedLink(g, name, files, kind = "calls") {
  g.unknown(name, kind);
  for (const l of g.links.filter(
    (l) => l.targetName === name && l.kind === kind,
  )) {
    assert.equal(l.data.uncertainty, "invalid-code", name);
    assert.deepEqual(l.data.cause, { files });
    assert.equal(Object.hasOwn(l.data, "targets"), false);
  }
}
test("every syntax error discards the entire file, including intact declarations", async () => {
  for (const bad of [
    "pub fn broken(){let x=;}",
    "pub struct Bad{x:u8",
    "impl A{fn f(&self){}",
    'pub fn g(){let s="abc;}impl A{fn f(self){}}fn h(){let t="x";}',
  ]) {
    const r = await rust.parse({
      path: "src/bad.rs",
      text: `pub struct A;pub fn intact(){}${bad}`,
    });
    assert.equal(r.status, "failed");
    assert.deepEqual(r.symbols, []);
    assert.deepEqual(r.links, []);
    assert.equal(r.diagnostics.length, 1);
  }
});
test("module paths and absent scope names name broken files, never targets", async () => {
  const sources = {
    "src/lib.rs": "mod broken;mod good;fn r(){broken::intact();good::f();}",
    "src/broken.rs": "pub fn intact(){}fn damaged(){let x=;}",
    "src/good.rs": "pub fn f(){}",
  };
  const g = await graph(sources);
  failedLink(g, "broken::intact", ["src/broken.rs"]);
  failedLink(g, "broken", ["src/broken.rs"], "modules");
  g.one("good::f", "f");
  assert.ok(!g.symbols.some((s) => s.file === "src/broken.rs"));
  sources["src/broken.rs"] = "pub fn intact(){}";
  const fixed = await graph(sources);
  fixed.one("broken::intact", "intact");
  assert.ok(!fixed.links.some((l) => l.data?.cause));
  const scope = await graph({
    "src/lib.rs": "fn r(){maybe();absent::f();}",
    "src/bin/other.rs": "fn main(){let x=;}",
  });
  // A separate binary is a separate scope: missing does not mean broken.
  scope.unknown("maybe");
  assert.equal(
    scope.links.find((l) => l.targetName === "maybe").data.uncertainty,
    "name-binding-unverified",
  );
  const root = await graph({
    "src/lib.rs": "fn bad(){let x=;}",
    "src/bin/run.rs": "fn main(){app::missing();}",
  });
  failedLink(root, "app::missing", ["src/lib.rs"]);
});
test("failed explicit import and missing closing brace cannot salvage targets", async () => {
  const g = await graph({
    "src/lib.rs": "mod bad;mod good;fn r(){bad::f();}",
    "src/bad.rs": "pub use crate::good::{f,",
    "src/good.rs": "pub fn f(){}",
  });
  failedLink(g, "bad::f", ["src/bad.rs"]);
  const method = await graph({
    "src/lib.rs": "mod bad;fn r(a:&bad::A){a.f();}",
    "src/bad.rs": "pub struct A;impl A{pub fn f(&self){}",
  });
  method.unknown("a.f");
  assert.ok(!method.symbols.some((s) => s.file === "src/bad.rs"));
  assert.notEqual(
    method.links.find((l) => l.targetName === "a.f").data.uncertainty,
    "invalid-code",
  );
});
test("failed diagnostics give the first grammar error with deterministic location", async () => {
  for (const [text, message, start, end] of [
    [
      "fn good(){}\nfn broken(){let x=;}",
      "line 2, column 18: unexpected `=`",
      29,
      30,
    ],
    ["fn f(){let x=1}", "line 1, column 15: missing `;`", 14, 14],
  ]) {
    const r = await rust.parse({ path: "src/bad.rs", text });
    assert.equal(r.status, "failed");
    assert.deepEqual(r.diagnostics, [{ message, range: { start, end } }]);
  }
});
test("conditional names cannot silently fall back to a different value", async () => {
  // rustc calls std::mem::drop without feature x, the project fn with it.
  const g = await graph(
    lib('#[cfg(feature="x")]fn drop(_:u8)->u8{1}fn run(){drop(1u8);}'),
  );
  g.unverified("drop", "drop");
  const u = await graph(
    lib(
      'mod m{pub fn drop(_:u8){}}#[cfg(feature="x")]use m::drop;fn run(){drop(1u8);}',
    ),
  );
  u.unverified("drop", "m::drop");
  const twins = await graph(
    lib(
      '#[cfg(feature="x")]fn f(){}#[cfg(not(feature="x"))]fn f(){}fn run(){f();}',
    ),
  );
  assert.equal(twins.targets("f")[0].length, 2);
  // Nothing else can bind `S`: where it is absent `run` does not build. A
  // bare value could be a local the lookup did not see, so it stays open.
  const only = await graph(
    lib('#[cfg(feature="x")]struct S;#[cfg(test)]fn f(){}fn run(_:S){f();}'),
  );
  only.one("S", "S", "types");
  only.unknown("f");
  // An import's sibling may be a library item: the gated module does not decide.
  const sibling = await graph(
    lib(
      "mod sync{#[cfg(not(a))]pub(crate) use std::sync::{Mutex};#[cfg(a)]pub(crate) use spin::{Mutex};#[cfg(any(a,test))]mod spin{pub struct Mutex;}}mod user{use crate::sync::Mutex;pub fn g(_:Mutex){}}",
    ),
  );
  sibling.unknown("Mutex", "types");
});

const workspace = {
  "Cargo.toml":
    '[workspace]\nmembers=["a","b"]\n[workspace.package]\nedition="2024"\n',
  "a/Cargo.toml": '[package]\nname="a"\nedition.workspace=true\n',
  "b/Cargo.toml": '[package]\nedition="2024"\nname="b"\n',
};
test("reachable failures are uncertainty, never inferred invalid-code", async () => {
  const g = await graph(
    {
      "a/src/lib.rs": "pub struct A; fn f(a:A){ A::from(a); }",
      "b/src/lib.rs": "pub fn broken( {",
    },
    {
      ...workspace,
      "a/Cargo.toml":
        workspace["a/Cargo.toml"] + '[dependencies]\nb={path="../b"}\n',
    },
  );
  const l = g.links.find((l) => l.targetName === "A::from");
  assert.equal(l.data.cause, undefined);
  // C-15: b cannot declare an inherent impl of A (only A's crate can), and
  // no trait impl makes the trait call definite, so b's failure is not named.
  assert.equal(l.data.uncertainty, "trait-dispatch");
});
test("a cfg-gated callee is definite only when the caller's cfg implies it", async () => {
  for (const [caller, callee, definite] of [
    ["a", "a", true],
    ["all(a,b)", "a", true],
    ["a", "all(a,b)", false],
    ["a", "not(a)", false],
    ["a", "b", false],
  ]) {
    const g = await graph(
      lib(
        `struct A; impl A {#[cfg(${callee})] fn f(&self){} #[cfg(${caller})] fn r(&self){self.f();Self::f(self);}}`,
      ),
    );
    if (definite) {
      g.one("self.f", "impl A::f");
      g.one("Self::f", "impl A::f");
    } else {
      g.unknown("self.f");
      g.unknown("Self::f");
    }
  }
});
test("cfg declaration and import alternatives both survive", async () => {
  const g = await graph(
    lib(
      'mod other {pub fn g()->u16{4}} #[cfg(feature="x")] fn g()->u16{1} #[cfg(not(feature="x"))] use other::g; fn run(){g();}',
    ),
  );
  assert.deepEqual(
    g
      .targets("g")[0]
      .map((s) => s.identity)
      .sort(),
    ["g", "other::g"],
  );
  // Non-complementary conditions: neither is proved to be compiled.
  const partial = await graph(
    lib(
      "mod other{pub fn g(){}}#[cfg(a)]fn g(){}#[cfg(b)]use other::g;fn r(){g();}",
    ),
  );
  partial.unknown("g");
  assert.deepEqual(
    partial
      .would("g")[0]
      .map((s) => s.identity)
      .sort(),
    ["g", "other::g"],
  );
});
test("only a traversed failed module is an invalid-code cause", async () => {
  const g = await graph({
    "src/lib.rs":
      "mod broken; mod good; use broken::f as bad; fn r(){broken::f();bad();good::f();missing();}",
    "src/broken.rs": "pub fn f(){let x = ;}",
    "src/good.rs": "pub fn f(){}",
  });
  for (const name of ["broken::f", "bad"]) {
    g.unknown(name);
    const l = g.links.find((l) => l.kind === "calls" && l.targetName === name);
    assert.deepEqual(l.data.cause, { files: ["src/broken.rs"] });
    assert.equal(l.data.uncertainty, "invalid-code");
    assert.equal(l.data.targets, undefined);
  }
  g.one("good::f", "f");
  const l = g.links.find((l) => l.targetName === "missing");
  assert.equal(l.data.cause, undefined);
  assert.equal(l.data.uncertainty, "failed-file-unseen-declarations");
});
test("feature conditions are independent across crates", async () => {
  // rustc: caller feature x enabled, dependency feature x disabled: trait f returns 2.
  const g = await graph(
    {
      "a/src/lib.rs":
        'use b::Tr;#[cfg(feature="x")]fn r(a:&b::A){a.f();b::m::g();}',
      "b/src/lib.rs":
        'pub struct A;#[cfg(feature="x")]impl A{pub fn f(&self)->u8{1}}pub trait Tr{fn f(&self)->u16;}impl Tr for A{fn f(&self)->u16{2}}pub mod m{mod other{pub fn g()->u16{2}}#[cfg(feature="x")]pub fn g()->u8{1}#[cfg(not(feature="x"))]pub use other::g;}',
    },
    {
      ...workspace,
      "a/Cargo.toml":
        workspace["a/Cargo.toml"] + '[dependencies]\nb={path="../b"}',
    },
  );
  g.unverified("a.f", "impl Tr for A::f");
  assert.deepEqual(
    g
      .targets("b::m::g")[0]
      .map((s) => s.identity)
      .sort(),
    ["m::g", "m::other::g"],
  );
});
