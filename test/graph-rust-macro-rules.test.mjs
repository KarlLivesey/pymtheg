// SPDX-License-Identifier: MIT
// macro_rules: names a macro may define or rebind, calls in macro arguments
// and bodies, and the textual and path scope of macros. Programs marked
// "prints" were checked with rustc: a definite link to a
// name the expansion rebinds would be wrong.
import assert from "node:assert/strict";
import { test } from "node:test";
import { app, graph, lib } from "./rust-graph-harness.ts";

const crate2021 = app("2021");
const r1k = (sources, manifests = { "Cargo.toml": crate2021 }) =>
  graph(sources, manifests, {}, { clean: true });
const main = (source) => r1k({ "src/main.rs": source });
const withOther = (extra = "") => ({
  "Cargo.toml":
    crate2021 +
    '[workspace]\nmembers=["other"]\n[dependencies]\nother={path="other"}\n' +
    extra,
  "other/Cargo.toml": '[package]\nname="other"\nedition="2021"\n',
});
/** The body calls derived at each expansion: the target, or null. */
const derivedState = (g, name) =>
  g.derivedTo(name).map((l) => (l.targetId ? l.target.identity : null));

test("a statement macro blocks sibling names only when it may define them", async () => {
  const run = (definition, call = "m!()") =>
    `${definition}\nfn helper() -> u8 { 1 }\nfn run() { ${call}; helper(); }\nfn main(){run()}`;
  for (const [definition, call] of [
    ["macro_rules! m { ($($t:tt)*) => { eprintln!($($t)*); } }"],
    ["macro_rules! m { () => { let helper = 1; } }"],
    [
      'macro_rules! m { ($e:expr) => { if let Some(_v) = $e { eprintln!("x"); } } }',
      "m!(Some(1))",
    ],
    ["", 'println!("a"); assert!(true)'],
  ])
    (await r1k({ "src/main.rs": run(definition, call) })).one(
      "helper",
      "helper",
    );
  for (const definition of [
    "macro_rules! m { () => { fn helper() -> u8 { 2 } } }",
    "macro_rules! m { ($($t:tt)*) => { $($t)* } }",
    "macro_rules! m { () => { other_crate_macro!(); } }",
    "macro_rules! m { ($n:ident) => { $n!(); } }",
  ])
    (await r1k({ "src/main.rs": run(definition) })).unresolved(
      "helper",
      "calls",
      /opaque-item-may-shadow-name/,
    );
  // A standard name rebound by an item-defining macro blocks too.
  (
    await main(`macro_rules! println { ($($tt:tt)*) => { fn helper() -> u8 { 2 } } }
fn helper() -> u8 { 1 }
fn run() { println!("x"); helper(); }
fn main(){ run() }`)
  ).unresolved("helper", "calls", /opaque-item-may-shadow-name/);
  // A macro_rules in another crate without macro_export is not this m!.
  const other = await r1k(
    {
      "src/main.rs":
        "fn helper() -> u8 { 1 }\nfn run() { m!(); helper(); }\nfn main(){run()}",
      "other/src/lib.rs":
        "macro_rules! m { () => { eprintln!(); } }\npub fn f(){ m!(); }",
    },
    withOther(),
  );
  other.unresolved("helper", "calls", /opaque-item-may-shadow-name/);
});

test("nested workspace macros: sibling calls stay definite and body calls belong to the caller", async () => {
  // ripgrep's messages macros.
  const g = await r1k({
    "src/main.rs": `#[macro_use]
mod messages;
fn eprint_nothing_searched() {}
fn search() -> u8 { err_message!("{}", 1); eprint_nothing_searched(); 0 }
fn main(){ search(); }`,
    "src/messages.rs": `
macro_rules! eprintln_locked {
    ($($tt:tt)*) => {{
        {
            use std::io::Write;
            let mut stderr = std::io::stderr().lock();
            if let Err(err) = writeln!(stderr, $($tt)*) {
                if err.kind() == std::io::ErrorKind::BrokenPipe { std::process::exit(0); }
            }
        }
    }}
}
macro_rules! message {
    ($($tt:tt)*) => { if crate::messages::messages() { eprintln_locked!($($tt)*); } }
}
macro_rules! err_message {
    ($($tt:tt)*) => { crate::messages::set_errored(); message!($($tt)*); }
}
pub(crate) fn messages() -> bool { true }
pub(crate) fn set_errored() {}
`,
  });
  g.one("eprint_nothing_searched", "eprint_nothing_searched");
  const set = g.derivedTo("crate::messages::set_errored");
  assert.equal(set.length, 1);
  assert.equal(set[0].target?.identity, "set_errored");
  assert.equal(set[0].source?.identity, "search");
  assert.deepEqual(derivedState(g, "crate::messages::messages"), ["messages"]);
});

test("calls in macro arguments resolve only where the macro is known to evaluate them", async () => {
  const g = await main(`struct S; impl S { fn name(&self) -> u8 { 1 } }
fn helper() -> u8 { 1 }
macro_rules! log_it { ($($t:tt)*) => { eprintln!($($t)*); } }
fn run(s: &S) -> bool {
    let check = |v: u8| v == 1;
    assert!(check(1));
    let hidden = || 2;
    let _ = stringify!(hidden());
    println!("{} {}", helper(), s.name());
    let _x = format!("{v}", v = crate::helper());
    assert_eq!(helper(), 1, "{}", helper());
    let _v = vec![helper(); 2];
    log_it!("{}", helper());
    matches!(helper(), Some(_))
}
fn main(){ run(&S); }`);
  g.one("helper", "helper");
  g.one("crate::helper", "helper");
  g.one("s.name", "impl S::name");
  g.one("check", "run");
  g.unresolved("hidden", "calls", /macro-argument-unverified/);
  g.none("Some");
  for (const source of [
    "fn helper() -> u8 { 1 }\nfn run() { let _ = some_crate::json!(helper()); }\nfn main(){ run() }",
    "macro_rules! s { ($($t:tt)*) => { stringify!($($t)*) } }\nfn helper() -> u8 { 1 }\nfn run() -> &'static str { s!(helper()) }\nfn main(){ run(); }",
    // A recursive tt-muncher (prints no call).
    'fn helper()->u8 { 1 }\nmacro_rules! r { () => {}; ($h:tt $($t:tt)*) => { r!($($t)*) } }\nfn main(){ r!(helper()); println!("no call"); }',
  ])
    (await main(source)).unresolved(
      "helper",
      "calls",
      /macro-argument-unverified/,
    );
});

test("calls in a macro body are definite only when the expansion cannot change them", async () => {
  const cases = [
    // [program, expected body-call targets]
    [
      `fn helper()->u8 { 1 }
macro_rules! note {()=>{ eprintln!("note"); }}
macro_rules! m {($($t:tt)*)=>{{ note!(); println!($($t)*); println!("{}",helper()); }}}
fn main(){m!("{}",helper());}`,
      ["helper"], // prints 1 1
    ],
    [
      `fn helper()->u8 { 1 }
macro_rules! m {($($t:tt)*)=>{{ some_crate::anything!(); println!($($t)*); println!("{}",helper()); }}}
fn main(){m!("{}",helper());}`,
      [null],
    ],
    [
      `fn helper() { println!("called"); }
macro_rules! m {()=>{{#[cfg(any())] helper();}}}
fn main(){m!(); println!("end");}`,
      [null], // prints end
    ],
    [
      `fn helper() { println!("called"); }
macro_rules! m {()=>{{ helper(); }}}
fn main(){m!();}`,
      ["helper"], // prints called
    ],
    [
      `fn helper()->u8 {println!("CALLED");1}
macro_rules! println {($($t:tt)*)=>{}}
macro_rules! m {()=>{{println!("{}",helper());}}}
fn main(){m!();std::println!("end");}`,
      [null], // a project println! is not std's: prints end
    ],
    [
      `fn helper()->u8 {println!("CALLED");1}
macro_rules! m {()=>{{println!("{}",helper());}}}
fn main(){m!();println!("end");}`,
      ["helper"], // prints CALLED 1 end
    ],
  ];
  for (const [source, expected] of cases)
    assert.deepEqual(derivedState(await main(source), "helper"), expected);
  // A nested item-defining macro rebinds forwarded and body names (prints 2 2).
  const nested = await main(`mod support {
    #[cfg(not(test))] pub fn make(_: &str) -> (u8, u8) { (0, 0) }
    #[cfg(test)] pub fn make(_: &str) -> (u8, u8) { (2, 3) }
}
macro_rules! check {
    ($name:ident, $run:expr) => {
        #[test]
        fn $name() {
            let (x, y) = crate::support::make(stringify!($name));
            $run(x, y);
        }
    };
}
check!(sum, |x, y| assert_eq!(x + y, 5));
fn helper()->u8 { 1 }
macro_rules! bind {()=>{fn helper()->u8 { 2 }}}
macro_rules! m {($($t:tt)*)=>{{ bind!(); println!($($t)*); println!("{}",helper()); }}}
fn main(){m!("{}",helper());}`);
  nested.unresolved("helper", "calls", /macro-argument-unverified/);
  const body = nested.derivedTo("helper");
  assert.equal(body.length, 1);
  assert.match(body[0].data.uncertainty, /macro-expansion-unverified/);
  const generated = nested.derivedTo("crate::support::make");
  assert.deepEqual(
    generated.map((l) => [
      l.target?.name,
      l.target?.data.conditions,
      l.data.conditions,
    ]),
    [["make", ["test"], ["test"]]],
  );
  // A multi-arm macro's body calls are possible, not definite.
  const arms =
    await main(`macro_rules! m { () => { crate::a(); }; ($e:expr) => { crate::b(); } }
fn a() {} fn b() {}
fn run() { m!(); }
fn main(){ run() }`);
  const a = arms.derivedTo("crate::a");
  assert.equal(a.length, 1);
  assert.equal(a[0].targetId, undefined);
  assert.match(a[0].data.uncertainty, /macro-arm-unverified/);
  assert.equal(a[0].data.targets.length, 1);
});

test("crate:: in an exported macro body is the call site's; $crate:: is the definition's", async () => {
  // prints crate:app dollar:a
  const g = await r1k(
    {
      "src/main.rs":
        'fn f() -> &\'static str { "app" }\nfn run() { other::m!(); }\nfn main(){ run(); }',
      "other/src/lib.rs":
        'pub fn f() -> &\'static str { "a" }\npub mod inner { pub fn touch() {} }\n#[macro_export] macro_rules! m { () => { println!("crate:{} dollar:{}", crate::f(), $crate::f()); $crate::inner::touch(); } }',
    },
    withOther(),
  );
  assert.deepEqual(
    g
      .derivedTo("crate::f")
      .map((l) => l.target?.file)
      .sort(),
    ["other/src/lib.rs", "src/main.rs"],
  );
  const touch = g.derivedTo("crate::inner::touch");
  assert.equal(touch[0].target?.file, "other/src/lib.rs");
  assert.equal(touch[0].source?.identity, "run");
});

test("a project macro named like a std macro replaces it only where it is in scope", async () => {
  for (const source of [
    `fn helper() -> u8 { println!("CALLED"); 1 }
mod m { #[macro_export] macro_rules! quiet { ($($t:tt)*) => {} } }
use crate::quiet as println;
fn main() { println!("{}", helper()); std::println!("end"); }`,
    `fn helper() -> u8 { std::println!("CALLED"); 1 }
#[macro_use] mod macros { macro_rules! println { ($($t:tt)*) => {} } }
fn main() { println!("{}", helper()); std::println!("end"); }`,
    `fn helper() -> u8 { std::println!("CALLED"); 1 }
fn main() { macro_rules! println { ($($t:tt)*) => {} } println!("{}", helper()); std::println!("end"); }`,
    // An unseen #[macro_use] crate fails closed.
    `#[macro_use] extern crate some_external_crate;
fn helper() -> u8 { 1 }
fn main() { println!("{}", helper()); }`,
  ])
    (await main(source)).notDefinite("helper");
  for (const source of [
    // Defined later in the file, or inside another function: std's println.
    `fn helper() -> u8 { 1 }
fn main() { println!("{}", helper()); }
macro_rules! println { ($($t:tt)*) => {} }`,
    `fn helper() -> u8 { 1 }
fn other() { macro_rules! println { ($($t:tt)*) => {} } println!("x"); }
fn main() { other(); println!("{}", helper()); }`,
  ])
    (await main(source)).one("helper", "helper");
  // Names in a transcriber are looked up at the call site.
  const defSite = await main(`use std::fmt::Write;
fn helper() -> u8 { 1 }
mod a {
    macro_rules! writeln { ($($t:tt)*) => { Ok::<(), std::fmt::Error>(()) } }
    #[macro_export] macro_rules! outer { () => { { let mut s = String::new(); let _ = writeln!(s, "{}", crate::helper()); s } } }
}
fn main() { let s = crate::outer!(); println!("[{}]", s.trim()); }`);
  assert.deepEqual(derivedState(defSite, "crate::helper"), ["helper"]);
  const callSite = await main(`use std::fmt::Write;
fn helper() -> u8 { 1 }
macro_rules! outer { () => { { let mut s = String::new(); let _ = writeln!(s, "{}", crate::helper()); s } } }
mod b {
    macro_rules! writeln { ($($t:tt)*) => { Ok::<(), std::fmt::Error>(()) } }
    pub fn go() -> String { outer!() }
}
fn main() { println!("[{}]", b::go().trim()); }`);
  assert.deepEqual(derivedState(callSite, "crate::helper"), [null]);
});

test("local_inner_macros sends bare macro names to the exporting crate", async () => {
  const app = `macro_rules! inner { () => { helper(); } }
fn helper() { std::println!("HELPER"); }
fn main() { m::outer!(); std::println!("END"); }`;
  const run = (local) =>
    r1k(
      {
        "src/main.rs": app,
        "m/src/lib.rs": `#[macro_export] macro_rules! inner { () => {{}} }
#[macro_export${local ? "(local_inner_macros)" : ""}]
macro_rules! outer { () => { inner!(); } }`,
      },
      {
        "Cargo.toml":
          crate2021 +
          '[workspace]\nmembers=["m"]\n[dependencies]\nm={path="m"}\n',
        "m/Cargo.toml": '[package]\nname="m"\nedition="2021"\n',
      },
    );
  // prints END: m's inner! runs, not the call site's.
  for (const l of (await run(true)).derivedTo("helper"))
    assert.equal(l.targetId, undefined);
  // prints HELPER END
  assert.deepEqual(derivedState(await run(false), "helper"), ["helper"]);
});

test("derives stay transparent unless an unseen crate's macros are in scope", async () => {
  const matcher = {
    "matcher/src/lib.rs":
      "pub struct Match { s: usize }\nimpl Match { pub fn new(s: usize) -> Match { Match { s } } pub fn start(&self) -> usize { self.s } }",
  };
  const manifests = (extra = "") => ({
    "Cargo.toml":
      crate2021 +
      '[workspace]\nmembers=["matcher"]\n[dependencies]\ngrep-matcher={path="matcher"}\n' +
      extra,
    "matcher/Cargo.toml": '[package]\nname="grep-matcher"\nedition="2021"\n',
  });
  const lines =
    "use grep_matcher::Match;\n#[derive(Debug)]\npub struct Step;\npub fn run() -> Match { Match::new(0) }\npub fn none() -> Option<u8> { None }";
  const module = await r1k(
    {
      "src/main.rs":
        "#[macro_use]\nmod macros;\nmod lines;\nfn main(){ lines::run(); }",
      "src/macros.rs": "macro_rules! noop { () => {} }",
      "src/lines.rs": lines,
      ...matcher,
    },
    manifests(),
  );
  module.one("grep_matcher::Match", "Match", "imports");
  module.one("Match::new", "impl Match::new");
  assert.equal(module.library("types", "Option")[0]?.symbol, "option::Option");
  const external = await r1k(
    {
      "src/main.rs":
        "#[macro_use]\nextern crate unseen_derive;\nmod lines;\nfn main(){ lines::run(); }",
      "src/lines.rs": lines,
      ...matcher,
    },
    // No crate cache holds it, so its source stays unread.
    manifests('unseen_derive="1"\n'),
  );
  // The unseen derive may generate any name, but not one that competes
  // with an explicit import (E0255) or a `use` head's crate (E0659).
  external.one("Match::new", "impl Match::new");
  assert.deepEqual(external.library("types", "Option"), [null]);
});

test("imports: an inner import shadows an outer one; a facade's extern crate alias resolves", async () => {
  const g =
    await main(`mod a { pub struct Match; impl Match { pub fn new() -> Match { Match } } }
mod b { pub struct Match; impl Match { pub fn new() -> Match { Match } } }
use a::Match;
fn run() { use crate::b::Match; let _ = Match::new(); }
fn main(){ run(); let _ = Match::new(); }`);
  const [inner, outer] = g.targetFiles("Match::new");
  assert.equal(inner.length, 1);
  assert.equal(outer.length, 1);
  assert.match(inner[0], /^b::impl Match::new@/);
  assert.match(outer[0], /^a::impl Match::new@/);
  const facade = await r1k(
    {
      "src/main.rs": "fn main(){ let _ = grep::matcher::Match::new(0); }",
      "grep/src/lib.rs": "pub extern crate grep_matcher as matcher;",
      "matcher/src/lib.rs":
        "pub struct Match;\nimpl Match { pub fn new(_: usize) -> Match { Match } }",
    },
    {
      "Cargo.toml":
        crate2021 +
        '[workspace]\nmembers=["matcher","grep"]\n[dependencies]\ngrep={path="grep"}\n',
      "grep/Cargo.toml":
        '[package]\nname="grep"\nedition="2021"\n[dependencies]\ngrep-matcher={path="../matcher"}\n',
      "matcher/Cargo.toml": '[package]\nname="grep-matcher"\nedition="2021"\n',
    },
  );
  facade.one("grep::matcher::Match::new", "impl Match::new");
});

test("macro paths follow export and import routes; bare names follow textual scope", async () => {
  // rustc: without feature x crate::m! is other (2u16); a conditional export
  // with x makes it m (1u8).
  for (const ed of ["2018", "2024"])
    for (const attr of [
      "",
      "#[cfg_attr(any(),macro_export)]",
      '#[cfg_attr(feature="x",macro_export)]',
      '#[cfg(feature="x")]#[macro_export]',
    ]) {
      const conditional = attr.includes("feature=");
      const g = await graph(
        lib(
          `${attr}macro_rules! m{()=>{1u8}}macro_rules! other{()=>{2u16}}${conditional ? '#[cfg(not(feature="x"))]' : ""}pub(crate)use other as m;pub fn run(){let x=crate::m!();}`,
        ),
        { "Cargo.toml": app(ed) },
      );
      if (conditional) {
        const l = g.links.find(
          (l) => l.kind === "macros" && l.targetName === "crate::m",
        );
        const d = g.decisions.find((d) => d.linkId === l.id);
        assert.equal(d?.targetId, undefined);
        const ids = d?.candidateIds ?? l.data?.targets ?? [];
        assert.deepEqual(
          ids.map((id) => g.symbols.find((s) => s.id === id).identity).sort(),
          ["m", "other"],
        );
      } else g.one("crate::m", "other", "macros");
    }
  // An exported macro lives at the crate root only (crate::sub::m is E0433).
  const root = await graph(
    lib(
      `mod sub{#[macro_export]macro_rules! m{()=>{1u8}}}fn run(){crate::m!();crate::sub::m!();}`,
    ),
  );
  root.one("crate::m", "sub::m", "macros");
  root.unknown("crate::sub::m", "macros");
  // A bare m! uses the textual route before a path import.
  const bare = await graph(
    lib(
      `macro_rules! m{()=>{1u8}}macro_rules! other{()=>{2u16}}pub(crate)use other as m;fn run(){m!();crate::m!();}`,
    ),
  );
  bare.one("m", "m", "macros");
  bare.one("crate::m", "other", "macros");
  // 2015 rejects importing a non-exported macro by path.
  const old = await graph(
    lib(`macro_rules! other{()=>{2u16}}use other as m;fn run(){crate::m!();}`),
    { "Cargo.toml": app("2015") },
  );
  old.unknown("crate::m", "macros");
  // The later same-scope definition wins (rustc: 2u16).
  const later = await graph(
    lib(
      "macro_rules! m{()=>{1u8}}macro_rules! m{()=>{2u16}}pub fn run()->u16{let v=m!();v as u16}",
    ),
  );
  assert.deepEqual(later.targetFiles("m", "macros"), [["m@25"]]);
  // #[macro_use] is not active before its mod item (rustc: sub::m, 2).
  const before = await graph(
    lib(
      "pub fn before()->u16{let v=m!();v as u16}#[macro_use]mod a{macro_rules! m{()=>{1u8}}}mod sub{#[macro_export]macro_rules! m{()=>{2u16}}}",
    ),
  );
  before.one("m", "sub::m", "macros");
});

test("an unreadable #[macro_use] module leaves macro names unverified, never caused", async () => {
  // `gap::<>()` is valid Rust the vendored grammar still rejects.
  const broken =
    "pub fn g()->u8{fn gap()->u8{1}gap::<>()}macro_rules! m{()=>{2u16}}";
  const g = await graph({
    "src/main.rs":
      "macro_rules! m{()=>{1u8}}#[macro_use]mod broken;pub fn run()->u16{let v=m!();v as u16}fn main(){run();broken::g();}",
    "src/broken.rs": broken,
  });
  g.unverified("m", "m", "macros");
  for (const l of g.links.filter(
    (l) => l.kind === "macros" && l.targetName === "m",
  )) {
    assert.match(l.data.uncertainty, /failed-file-unseen-declarations/);
    assert.equal(l.data.cause, undefined);
  }
  // A failed parent cannot prove its child's ancestry or invent a cause.
  const parent = await graph({
    "src/main.rs": "mod parent;fn main(){parent::child::run();}",
    "src/parent.rs": broken + "pub mod child;",
    "src/parent/child.rs": "pub fn run()->u16{m!()}",
  });
  parent.unknown("m", "macros");
  const l = parent.links.find(
    (l) => l.kind === "macros" && l.targetName === "m",
  );
  assert.equal(l.data.cause, undefined);
  assert.deepEqual(l.data.targets ?? [], []);
});
