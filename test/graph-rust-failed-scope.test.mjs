// SPDX-License-Identifier: MIT
// C-15: a Rust file that cannot be read withholds only the links whose answer
// its content could change. Each case pairs a link the failed file could
// change (withheld, with the failed-file reason) with a twin it cannot
// change (resolved, or unresolved for its own visible reason only).
// A failed file here is one the parser rejects; `fn broken( {` is never Rust.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import * as graphStore from "../dist/graph/store.js";

const BROKEN = "pub fn broken( {\n";
const FAILED = "failed-file-unseen-declarations";
const crate = (name, deps = "") =>
  `[package]\nname="${name}"\nedition="2024"\nversion="0.1.0"\n${deps}`;

async function index(files) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-c15-"));
  const store = openSqliteGraphStore(":memory:", "c15");
  try {
    for (const [path, text] of Object.entries({
      "Cargo.toml": crate("app"),
      ...files,
    })) {
      await mkdir(dirname(join(scratch, path)), { recursive: true });
      await writeFile(join(scratch, path), text);
    }
    const report = await indexProject(
      scratch,
      new LanguageRegistry([rust]),
      graphStore.graphStorage(store),
    );
    const symbols = new Map(
      graphStore.findSymbols(store).map((s) => [s.id, s]),
    );
    const links = graphStore.links(store);
    return { failed: report.failed, links, symbols };
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The single link named `name` of `kind` in `file`, as a plain answer. */
function answer(g, file, name, kind = "calls") {
  const ls = g.links.filter(
    (l) => l.file === file && l.kind === kind && l.targetName === name,
  );
  assert.equal(ls.length, 1, `${file} ${kind} ${name}`);
  const l = ls[0];
  const target = l.targetId ? g.symbols.get(l.targetId) : undefined;
  const reasons = (l.data.uncertainty ?? "").split(/;\s*/).filter(Boolean);
  return {
    resolution: l.resolution,
    target: target ? `${target.file}#${target.identity}` : null,
    failed: reasons.includes(FAILED) || reasons.includes("invalid-code"),
    reasons,
  };
}
const definite = (target) => ({ resolution: "resolved", target });

test("one unreadable file withholds exactly the links its content could change", async () => {
  const g = await index({
    "Cargo.toml": crate("app", '[dependencies]\nelsewhere = "1"\n'),
    "src/lib.rs": [
      "mod early; mod bad; mod good; mod m; mod n; mod user;",
      "mod a; mod b; mod c; mod gated; mod split; mod late; mod mac;",
      "fn r() { bad::f(); bad::inner::g(); bad::child::h(); good::f(); good::inner::g(); good::child::h(); }",
      "fn s() -> good::T { good::make(); let _ = good::LIMIT; good::T }",
      "fn t() { crate::shown!(); crate::hidden!(); }",
    ].join("\n"),
    // Never read: the readable lines before the parse error are not used.
    "src/bad.rs":
      [
        "pub fn f() {}",
        "pub mod inner { pub fn g() {} }",
        "pub fn h() {}",
        "pub struct Thing;",
        "impl crate::good::T { pub fn make() {} }",
        "#[macro_export] macro_rules! hidden { () => {} }",
        "mod child;",
      ].join("\n") +
      "\n" +
      BROKEN,
    "src/bad/child.rs": "pub fn h() {}\nfn r() { super::f(); }",
    "src/good.rs": [
      "pub fn f() {}",
      "pub mod inner { pub fn g() {} }",
      "pub mod child;",
      "pub fn h() {}",
      "pub struct Thing;",
      "pub struct T;",
      "pub fn make() {}",
      "pub const LIMIT: u8 = 1;",
      "#[macro_export] macro_rules! shown { () => {} }",
    ].join("\n"),
    "src/good/child.rs": "pub fn h() {}\nfn r() { super::f(); }",
    // A glob of the failed module could supply `h`; a local item shadows any
    // glob, so `k` is proved even beside the same glob.
    "src/m.rs": "use crate::bad::*;\nfn k() {}\nfn r() { h(); k(); }",
    "src/n.rs":
      "pub use crate::bad::Thing;\npub use crate::good::Thing as Other;",
    "src/user.rs": "use crate::n::{Thing, Other};\nfn r(_: Thing, _: Other) {}",
    // A parameter is a path pattern if a constant of its name is in scope:
    // a glob of the failed module could supply one; a readable glob cannot;
    // an outside import could, whatever the failed file holds.
    "src/a.rs": "use crate::bad::*;\nfn r(config: u8) -> u8 { config }",
    "src/b.rs": "use crate::good::*;\nfn r(config: u8) -> u8 { config }",
    "src/c.rs": "use elsewhere::config;\nfn r(config: u8) -> u8 { config }",
    // The failed file could hold S's impl for every configuration but unix;
    // two readable impls for different instantiations are a visible doubt.
    "src/gated.rs":
      "pub struct S;\n#[cfg(unix)]\nimpl S { pub fn new() -> S { S } }\nfn r() { S::new(); }",
    "src/split.rs":
      "pub struct P<T>(T);\nimpl P<u8> { pub fn new() -> Self { P(0) } }\nimpl P<u16> { pub fn new() -> Self { P(0) } }\nfn r() { P::new(); }",
    // The failed module could define macros for modules declared after it.
    "src/early.rs": "fn r() -> Vec<u8> { vec![] }",
    "src/late.rs": "fn r() -> Vec<u8> { vec![] }",
    // A receiver produced by a macro the failed file could define (rustls).
    "src/mac.rs":
      'fn r() -> usize { let finished = make_message!(); finished.len() }\nfn s() -> usize { "ab".len() }',
  });
  assert.deepEqual(g.failed, ["src/bad.rs"]);
  const withheld = (file, name, kind = "calls") => {
    const a = answer(g, file, name, kind);
    assert.equal(a.resolution, "unresolved", name);
    assert.equal(a.failed, true, `${file} ${name}`);
    return a;
  };
  const proved = (file, name, target, kind = "calls") => {
    const a = answer(g, file, name, kind);
    assert.deepEqual(
      { resolution: a.resolution, target: a.target },
      definite(target),
      `${file} ${name}`,
    );
  };
  for (const name of ["bad::f", "bad::inner::g", "bad::child::h"])
    withheld("src/lib.rs", name);
  assert.deepEqual(answer(g, "src/lib.rs", "bad::f").reasons, ["invalid-code"]);
  proved("src/lib.rs", "good::f", "src/good.rs#f");
  proved("src/lib.rs", "good::inner::g", "src/good.rs#inner::g");
  proved("src/lib.rs", "good::child::h", "src/good/child.rs#h");
  // A file below the failed module has no known module path.
  assert.equal(
    answer(g, "src/bad/child.rs", "super::f").resolution,
    "unresolved",
  );
  proved("src/good/child.rs", "super::f", "src/good.rs#f");
  withheld("src/m.rs", "h");
  proved("src/m.rs", "k", "src/m.rs#k");
  withheld("src/user.rs", "Thing", "types");
  proved("src/user.rs", "Other", "src/good.rs#Thing", "types");
  // An unseen impl cannot change an explicit path to a fn, type or const.
  proved("src/lib.rs", "good::make", "src/good.rs#make");
  proved("src/lib.rs", "good::LIMIT", "src/good.rs#LIMIT", "values");
  proved("src/lib.rs", "good::T", "src/good.rs#T", "types");
  // Two exported macros of one name do not compile: no hidden competitor.
  proved("src/lib.rs", "crate::shown", "src/good.rs#shown", "macros");
  withheld("src/lib.rs", "crate::hidden", "macros");
  withheld("src/a.rs", "config", "values");
  proved("src/b.rs", "config", "src/b.rs#r", "values");
  assert.equal(answer(g, "src/c.rs", "config", "values").failed, false);
  assert.equal(
    answer(g, "src/c.rs", "config", "values").resolution,
    "unresolved",
  );
  withheld("src/gated.rs", "S::new");
  const split = answer(g, "src/split.rs", "P::new");
  assert.equal(split.resolution, "unresolved");
  assert.equal(split.failed, false);
  withheld("src/late.rs", "vec", "macros");
  assert.equal(
    answer(g, "src/early.rs", "vec", "macros").resolution,
    "library",
  );
  const [macro, literal] = g.links
    .filter(
      (l) =>
        l.file === "src/mac.rs" &&
        l.kind === "calls" &&
        l.data.method === "len",
    )
    .sort((a, b) => a.range.start - b.range.start);
  assert.equal(macro.resolution, "unresolved");
  assert.ok(macro.data.uncertainty.split("; ").includes(FAILED));
  assert.equal(literal.resolution, "library");
  assert.equal(literal.libraries[0].symbol, "str::len");
});

test("method calls: the autoref step needs every crate in reach readable; the first step does not", async () => {
  const files = (broken) => ({
    "Cargo.toml":
      '[workspace]\nmembers=["a","b"]\n[workspace.package]\nedition="2024"\n',
    "a/Cargo.toml": crate("a", '[dependencies]\nb={path="../b"}\n'),
    "b/Cargo.toml": crate("b"),
    "c/Cargo.toml": crate("c"),
    "a/src/lib.rs": [
      broken === "a" ? "mod bad;" : "",
      "pub struct S;",
      "impl S { pub fn m(&self) {} }",
      // `s` is owned: `m` is found at the autoref step, after every by-value
      // trait method an unseen impl could add. `t` is a reference: first step.
      "fn r(s: S, t: &S) { s.m(); t.m(); }",
    ].join("\n"),
    ...(broken === "a" ? { "a/src/bad.rs": BROKEN } : {}),
    "b/src/lib.rs": broken === "b" ? BROKEN : "pub fn ok() {}",
    "c/src/lib.rs": broken === "c" ? BROKEN : "pub fn ok() {}",
  });
  const call = (g, receiver) =>
    g.links.find(
      (l) =>
        l.file === "a/src/lib.rs" &&
        l.kind === "calls" &&
        l.data.method === "m" &&
        l.targetName.startsWith(receiver),
    );
  // A failed file in the caller's crate or in a dependency: autoref withheld.
  for (const broken of ["a", "b"]) {
    const g = await index(files(broken));
    const s = call(g, "s");
    assert.equal(s.resolution, "unresolved", broken);
    assert.ok(s.data.uncertainty.split("; ").includes(FAILED), broken);
    const t = call(g, "t");
    assert.equal(t.resolution, "resolved", broken);
    assert.equal(g.symbols.get(t.targetId).identity, "impl S::m");
  }
  // A failed file in a crate the caller does not depend on: both resolve.
  const g = await index(files("c"));
  assert.deepEqual(g.failed, ["c/src/lib.rs"]);
  for (const receiver of ["s", "t"]) {
    const l = call(g, receiver);
    assert.equal(l.resolution, "resolved", receiver);
    assert.equal(g.symbols.get(l.targetId).identity, "impl S::m");
  }
});

test("an unseen inherent impl must be in the type's crate to explain a miss", async () => {
  const workspace = {
    "Cargo.toml":
      '[workspace]\nmembers=["a","b"]\n[workspace.package]\nedition="2024"\n',
    "a/Cargo.toml": crate("a", '[dependencies]\nb={path="../b"}\n'),
    "b/Cargo.toml": crate("b"),
  };
  // `A::from` is a trait associated function: never definite here. Only an
  // inherent `from` could make it one, and only A's own crate can declare it.
  const own = await index({
    ...workspace,
    "a/src/lib.rs": "mod bad;\npub struct A;\nfn f(a: A) { A::from(a); }",
    "a/src/bad.rs": BROKEN,
    "b/src/lib.rs": "pub fn ok() {}",
  });
  const mine = answer(own, "a/src/lib.rs", "A::from");
  assert.equal(mine.resolution, "unresolved");
  assert.ok(mine.reasons.includes(FAILED));
  const dependency = await index({
    ...workspace,
    "a/src/lib.rs": "pub struct A;\nfn f(a: A) { A::from(a); }",
    "b/src/lib.rs": BROKEN,
  });
  const theirs = answer(dependency, "a/src/lib.rs", "A::from");
  assert.equal(theirs.resolution, "unresolved");
  assert.deepEqual(theirs.reasons, ["trait-dispatch"]);
});

test("receivers: a type declared in the failed file withholds; a closure parameter's type meets it too", async () => {
  // From alacritty (display/mod.rs:1441): `self.window` has a type declared
  // in a file the parser rejected (display/window.rs:136, attributes on a
  // parameter), so the chain on it is withheld. The same chain through a
  // readable type resolves. C-21's grammar reads those attributes, so the
  // file is kept unreadable with an empty turbofish (`gap::<>()`), a shape
  // that stays a grammar gap.
  const g = await index({
    "src/lib.rs": "mod display;",
    "src/display/mod.rs": [
      "mod window; mod size;",
      "use window::Window; use size::Size;",
      "struct Display { window: Window, size: Size }",
      "impl Display {",
      "  fn frame(&mut self) { self.window.current_monitor(); self.size.width(); }",
      "  fn each(&self, items: &[Size]) { items.iter().for_each(|x| x.height()); }",
      "}",
    ].join("\n"),
    "src/display/window.rs": [
      "pub struct Window;",
      "impl Window {",
      "  pub fn new(",
      "    title: &str,",
      "    #[rustfmt::skip]",
      '    #[cfg(all(feature = "x11", not(any(target_os = "macos", windows))))]',
      "    x11_visual: Option<u32>,",
      "  ) -> Window { Window }",
      "  pub fn current_monitor(&self) {}",
      "}",
      "fn gap() -> u8 { 1 }",
      "fn use_gap() -> u8 { gap::<>() }",
    ].join("\n"),
    "src/display/size.rs": [
      "#[derive(Clone, Copy)]",
      "pub struct Size;",
      "impl Size { pub fn width(self) -> f32 { 0.0 } pub fn height(&self) -> f32 { 0.0 } }",
    ].join("\n"),
  });
  assert.deepEqual(g.failed, ["src/display/window.rs"]);
  const monitor = g.links.find((l) => l.data?.method === "current_monitor");
  assert.equal(monitor.resolution, "unresolved");
  assert.ok(monitor.data.uncertainty.split("; ").includes("invalid-code"));
  const width = g.links.find((l) => l.data?.method === "width");
  assert.equal(width.resolution, "resolved");
  assert.equal(g.symbols.get(width.targetId).identity, "impl Size::width");
  // The closure parameter is `&Size` from `Iterator::for_each`'s bound; an
  // impl of `Size` in the unread window.rs could add a `height`.
  const height = g.links.find((l) => l.data?.method === "height");
  assert.equal(height.resolution, "unresolved");
  assert.equal(height.data.uncertainty.includes(FAILED), true);
});
