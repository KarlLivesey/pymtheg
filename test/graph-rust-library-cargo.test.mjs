// SPDX-License-Identifier: MIT
// Cargo dependency targets: library links name the dependency crate and its locked version
// only along a proven Cargo edge, including vendored and overridden sources.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { graph as index, indexed, rust } from "./rust-graph-harness.ts";
import { macroLock, registrySource } from "./graph-rust-macro-lock.ts";
import * as graphStore from "../dist/graph/store.js";
import { pruneHooks } from "../dist/graph/cache-prune.js";
const manifest = (edition = "2021", body = "") =>
  `[package]\nname="app"\nversion="0.1.0"\nedition="${edition}"\n${body}`;
/** Each site's library answer, project target identity, or null. */
const graph = async (sources, manifests = { "Cargo.toml": manifest() }) =>
  (await index(sources, manifests, {}, { clean: true })).library;
const indexFixture = indexed;

test("library paths, imports, preludes, Cargo aliases and version sources", async () => {
  const lookup = await graph(
    {
      "src/lib.rs": `
    use std::collections::HashMap;
    use serialization::Serialize;
    extern crate any_how as errors;
    // From ripgrep, crates/ignore/src/gitignore.rs.
    use regex_automata::{meta::Regex, util::syntax};
    fn bounds<T: Serialize + TryInto<u8>>() {}
    fn run() {
      let mut map = HashMap::new();
      std::mem::swap(&mut map, &mut HashMap::new());
      let _: HashMap<u8, u8> = HashMap::with_capacity(1);
      let vector: Vec<u8> = vec![1];
      println!("hi");
      drop(Some(vector));
      let _ = <u8 as Into<u32>>::into(1);
    }
    fn fail() -> Result<(), errors::Error> { let _ = errors::bail!("missing"); Ok(()) }
    mod with_derive {
      use serialization::Serialize;
      #[derive(Serialize)]
      struct Example;
    }
    mod with_attribute {
      #[tokio::main]
      async fn main() {}
    }
  `,
    },
    {
      "Cargo.toml": manifest(
        "2021",
        `
    [dependencies]
    serialization={package="serde",version="=1.0.219",features=["derive"]}
    any-how={package="anyhow",version="1"}
    regex-automata="0.4"
    tokio={version="1",features=["macros","rt-multi-thread"]}
  `,
      ),
      "Cargo.lock": macroLock(
        [
          ["serde", "1.0.219", ["serde_derive", "1.0.219"]],
          ["tokio", "1.54.1", ["tokio-macros", "2.7.2"]],
          ["anyhow", "1.0.104"],
          ["regex-automata", "0.4.14"],
        ],
        "0.1.0",
      ),
    },
  );
  const standard = (symbol, evidence) => ({
    ecosystem: "rust-std",
    unit: "std",
    symbol,
    evidence,
  });
  assert.deepEqual(lookup("imports", "std::collections::HashMap"), [
    standard("collections::HashMap", "qualified-path"),
  ]);
  assert.deepEqual(
    lookup("calls", "HashMap::new"),
    Array(2).fill(standard("collections::HashMap::new", "import-binding")),
  );
  assert.deepEqual(lookup("calls", "HashMap::with_capacity"), [
    standard("collections::HashMap::with_capacity", "import-binding"),
  ]);
  assert.deepEqual(lookup("calls", "std::mem::swap"), [
    standard("mem::swap", "qualified-path"),
  ]);
  assert.deepEqual(lookup("types", "Vec"), [
    standard("vec::Vec", "declared-builtin"),
  ]);
  assert.deepEqual(lookup("calls", "Some"), [
    standard("option::Option::Some", "declared-builtin"),
  ]);
  assert.deepEqual(lookup("calls", "drop"), [
    standard("mem::drop", "declared-builtin"),
  ]);
  assert.deepEqual(lookup("calls", "<u8asInto<u32>>::into"), [
    standard("convert::Into::into", "explicit-trait"),
  ]);
  assert.deepEqual(lookup("macros", "println"), [
    standard("println!", "declared-builtin"),
  ]);
  assert.deepEqual(lookup("macros", "vec"), [
    standard("vec!", "declared-builtin"),
  ]);
  assert.deepEqual(lookup("macros", "errors::bail"), [
    {
      ecosystem: "cargo",
      unit: "anyhow",
      symbol: "bail!",
      version: "1.0.104",
      versionSource: "Cargo.lock",
      evidence: "import-binding",
    },
  ]);
  assert.deepEqual(lookup("imports", "any_how"), [
    {
      ecosystem: "cargo",
      unit: "anyhow",
      evidence: "import-path",
      version: "1.0.104",
      versionSource: "Cargo.lock",
    },
  ]);
  // A registry crate's item namespace is unknown without its source: the
  // crate alone, since its source is not downloaded.
  assert.deepEqual(lookup("imports", "regex_automata::meta::Regex"), [
    {
      ecosystem: "cargo",
      unit: "regex-automata",
      version: "0.4.14",
      versionSource: "Cargo.lock",
      evidence: "import-path",
    },
  ]);
  const serde = (symbol) => ({
    ecosystem: "cargo",
    unit: "serde",
    symbol,
    version: "1.0.219",
    versionSource: "Cargo.lock",
    evidence: "import-binding",
  });
  assert.deepEqual(lookup("types", "Serialize"), [serde("Serialize")]);
  assert.deepEqual(lookup("macros", "Serialize"), [
    serde("#[derive(Serialize)]"),
  ]);
  assert.deepEqual(lookup("macros", "tokio::main"), [
    {
      ecosystem: "cargo",
      unit: "tokio",
      symbol: "#[main]",
      version: "1.54.1",
      versionSource: "Cargo.lock",
      evidence: "qualified-path",
    },
  ]);
  assert.deepEqual(lookup("types", "TryInto"), [
    standard("convert::TryInto", "declared-builtin"),
  ]);
});

test("workspace dependencies select versions only on a proven Cargo edge", async () => {
  const sources = {
    "app/src/lib.rs":
      "fn bound<T: Serial::Serialize>() {} fn f() { helper::local(); }",
    "helper/src/lib.rs": "pub fn local() {}",
  };
  const manifests = {
    "Cargo.toml": `[workspace]\nmembers=["app", "helper"]\n[workspace.dependencies]\nSerial={package="serde",version="1"}`,
    "app/Cargo.toml": manifest(
      "2024",
      `[dependencies]\nSerial={workspace=true}\nhelper={path="../helper"}`,
    ),
    "helper/Cargo.toml": manifest().replace('"app"', '"helper"'),
  };
  const source = "registry+https://github.com/rust-lang/crates.io-index";
  const lockfile = (edges) => `version=4
    [[package]]
    name="app"
    version="0.1.0"
    dependencies=${JSON.stringify(edges)}
    [[package]]
    name="serde"
    version="1.0.218"
    source="${source}"
    [[package]]
    name="serde"
    version="1.0.219"
    source="${source}"
  `;
  const named = {
    ecosystem: "cargo",
    unit: "serde",
    symbol: "Serialize",
    evidence: "qualified-path",
  };
  const first = await graph(sources, {
    ...manifests,
    "Cargo.lock": lockfile(["serde 1.0.219"]),
  });
  assert.deepEqual(first("types", "Serial::Serialize"), [
    { ...named, version: "1.0.219", versionSource: "Cargo.lock" },
  ]);
  assert.deepEqual(first("calls", "helper::local"), ["local"]);
  const both = await graph(sources, {
    ...manifests,
    "Cargo.lock": lockfile(["serde 1.0.218", "serde 1.0.219"]),
  });
  assert.deepEqual(both("types", "Serial::Serialize"), [named]);
});

test("exact library queries include imports and invocations of known macros", async (t) => {
  // Present source pins thiserror's derive and the kinds of `items`'
  // re-exports; tokio's source is absent.
  const { pin } = await registrySource(t, [
    [
      "thiserror",
      "2.0.18",
      {
        "Cargo.toml":
          '[package]\nname="thiserror"\nversion="2.0.18"\nedition="2021"\n[dependencies.thiserror-impl]\nversion="=2.0.18"\n',
        "src/lib.rs": "pub use thiserror_impl::*;\n",
      },
    ],
    [
      "thiserror-impl",
      "2.0.18",
      {
        "Cargo.toml":
          '[package]\nname="thiserror-impl"\nversion="2.0.18"\nedition="2021"\n[lib]\nproc-macro=true\n',
        "src/lib.rs":
          "use proc_macro::TokenStream;\n#[proc_macro_derive(Error, attributes(error, from, source))]\npub fn derive_error(input: TokenStream) -> TokenStream { input }\n",
      },
    ],
    [
      "items",
      "1.0.0",
      {
        "Cargo.toml":
          '[package]\nname="items"\nversion="1.0.0"\nedition="2021"\n',
        "src/lib.rs": "pub mod nested;\npub use nested::Thing as Renamed;\n",
        "src/nested.rs": "pub struct Thing { pub field: u8 }\n",
      },
    ],
  ]);
  const store = await indexFixture(t, {
    "src/lib.rs": `
    // From RustCrypto/hashes, sha1/src/compress/loongarch64_asm.rs.
    use core::arch::asm;
    use core::assert_eq as check;
    // As in Serde's derive crate, import through an explicit crate binding.
    extern crate syn;
    use syn::parse_macro_input as parse;
    use thiserror::Error as Query;
    use unknown::Export;
    use items::{nested::Thing, Renamed};
    fn assembly() { unsafe { let _ = asm!("nop"); } }
    fn parse(input: proc_macro::TokenStream) { let _ = parse!(input as syn::DeriveInput); }
    fn check() { let _ = check!(1, 1); }
    mod mixed {
      use core::panic;
      fn panic() { let _ = core::panic!("example"); }
    }
    mod derived {
      use thiserror::Error as Query;
      #[derive(Query)]
      struct Example;
    }
    mod attributed {
      use tokio::main as launch;
      #[launch]
      async fn entry() {}
    }
  `,
    "Cargo.toml": manifest(
      "2024",
      '[dependencies]\nsyn="3"\nthiserror="2"\ntokio={version="1",features=["macros","rt-multi-thread"]}\nunknown="1"\nitems="1"\n',
    ),
    "Cargo.lock": pin(
      macroLock(
        [
          ["syn", "3.0.10"],
          ["thiserror", "2.0.18", ["thiserror-impl", "2.0.18"]],
          ["tokio", "1.54.1", ["tokio-macros", "2.7.2"]],
          ["unknown", "1.0.0"],
          ["items", "1.0.0"],
        ],
        "0.1.0",
      ),
    ),
  });
  for (const [unit, symbol, expected] of [
    ["core", "arch::asm!", ["imports", "macros"]],
    ["core", "assert_eq!", ["imports", "macros"]],
    ["core", "panic!", ["macros"]],
    ["core", "panic", []],
    ["syn", "parse_macro_input!", ["macros"]],
    ["thiserror", "#[derive(Error)]", ["imports", "imports", "macros"]],
    ["tokio", "#[main]", ["macros"]],
    ["unknown", "Export", []],
    ["items", "nested::Thing", ["imports"]],
    ["items", "Renamed", ["imports"]],
  ]) {
    assert.deepEqual(
      graphStore
        .libraryUses(store, unit, symbol, 10)
        .map(({ kind }) => kind)
        .sort(),
      expected,
      `${unit} ${symbol}`,
    );
    assert.equal(
      graphStore.libraryUseCount(store, unit, symbol),
      expected.length,
    );
  }
});

test("a guessed placement does not put a cfg on a known module declaration", async (t) => {
  const store = await indexFixture(t, {
    "Cargo.toml": manifest(),
    "src/lib.rs": "mod chosen; mod elsewhere; use crate::chosen as kept;",
    "src/chosen.rs": "pub fn known() {}",
    "src/elsewhere.rs": '#[path="./alternate/chosen.rs"] mod chosen;',
    "src/alternate/chosen.rs": "pub fn alternate() {}",
  });
  const chosen = graphStore
    .links(store)
    .find(
      (link) => link.kind === "imports" && link.targetName === "crate::chosen",
    );
  assert.equal(chosen.resolution, "resolved");
  assert.equal(
    graphStore.findSymbols(store).find(({ id }) => id === chosen.targetId)
      .identity,
    "chosen",
  );
  assert.equal(chosen.data.uncertainty, undefined);
});

test("a directory source resolves a versioned vendor crate and withholds an uncaptured one", async (t) => {
  const config =
    '[source.crates-io]\nreplace-with="vendored-sources"\n[source.vendored-sources]\ndirectory="vendor"\n';
  const store = await indexFixture(t, {
    "Cargo.toml": manifest("2021", '[dependencies]\nitoa="1"\nmissing="1"\n'),
    "Cargo.lock": `version=4
      [[package]]
      name="app"
      version="0.1.0"
      dependencies=["itoa", "missing"]
      [[package]]
      name="itoa"
      version="1.0.18"
      source="registry+https://github.com/rust-lang/crates.io-index"
      [[package]]
      name="missing"
      version="1.0.0"
      source="registry+https://github.com/rust-lang/crates.io-index"
    `,
    "src/lib.rs": "fn f(_: itoa::Buffer, _: missing::Type) {}",
    "vendor/itoa-1.0.18/src/lib.rs": "pub struct Buffer;",
    ".cargo/config.toml": config,
    "vendor/itoa-1.0.18/Cargo.toml":
      '[package]\nname="itoa"\nversion="1.0.18"\nedition="2021"\n',
  });
  const types = graphStore.links(store).filter(({ kind }) => kind === "types");
  const buffer = types.find(({ targetName }) => targetName === "itoa::Buffer");
  assert.equal(buffer.resolution, "resolved");
  assert.equal(
    graphStore.findSymbols(store, { name: "Buffer" })[0].id,
    buffer.targetId,
  );
  assert.equal(
    types.find(({ targetName }) => targetName === "missing::Type").resolution,
    "unresolved",
  );
});

test("Cargo vendor uses the locked Git source and selector", async (t) => {
  const git = "https://github.com/dtolnay/itoa";
  const tag = `git+${git}?tag=1.0.18`;
  const branch = `git+${git}?branch=other`;
  const hash = "1234567890abcdef1234567890abcdef12345678";
  const store = await indexFixture(t, {
    "Cargo.toml": manifest(
      "2021",
      `
      [dependencies]
      itoa = { git = "${git}.git/", tag = "1.0.18" }
      other = { package = "itoa", git = "${git}", branch = "other" }
      missing = { git = "${git}", tag = "1.0.18" }
      unlocked = { git = "${git}", tag = "1.0.18", version = "=1.0.18" }
    `,
    ),
    ".cargo/config.toml": `
      [source."${tag}"]
      git = "${git}"
      tag = "1.0.18"
      replace-with = "vendored-sources"
      [source.vendored-sources]
      directory = "vendor"
    `,
    "Cargo.lock": `version = 4
      [[package]]
      name = "app"
      version = "0.1.0"
      dependencies = ["itoa 1.0.18 (${tag})", "itoa 1.0.18 (${branch})", "missing"]
      [[package]]
      name = "itoa"
      version = "1.0.18"
      source = "${tag}#${hash}"
      [[package]]
      name = "itoa"
      version = "1.0.18"
      source = "${branch}#${hash}"
      [[package]]
      name = "missing"
      version = "1.0.18"
      source = "${tag}#${hash}"
    `,
    "src/lib.rs":
      "fn f(_: itoa::Buffer, _: other::Buffer, _: missing::Type, _: unlocked::Type) {}",
    "vendor/itoa/Cargo.toml":
      '[package]\nname="itoa"\nversion="1.0.18"\nedition="2021"\n',
    "vendor/itoa/src/lib.rs": "pub struct Buffer;",
    "vendor/unlocked/Cargo.toml":
      '[package]\nname="unlocked"\nversion="1.0.18"\nedition="2021"\n',
    "vendor/unlocked/src/lib.rs": "pub struct Type;",
  });
  const links = new Map(
    graphStore
      .links(store)
      .filter(({ kind }) => kind === "types")
      .map((link) => [link.targetName, link]),
  );
  assert.equal(
    links.get("itoa::Buffer").targetId,
    graphStore.findSymbols(store, { name: "Buffer" })[0].id,
  );
  assert.equal(links.get("other::Buffer").resolution, "library");
  assert.equal(links.get("missing::Type").resolution, "unresolved");
  assert.equal(links.get("unlocked::Type").resolution, "unresolved");
});

test("an independent type reference is credited without claiming its unproven associated member", async (t) => {
  // An empty Cargo cache of the test's own: `serde_test` is not downloaded,
  // whatever the machine's cache holds.
  await registrySource(t, []);
  const lookup = await graph(
    {
      "src/lib.rs":
        'use serde_test::Token; fn token() -> Token { Token::Str("sample") }',
    },
    { "Cargo.toml": manifest("2021", '[dependencies]\nserde_test="1"\n') },
  );
  assert.deepEqual(lookup("types", "Token"), [
    {
      ecosystem: "cargo",
      unit: "serde_test",
      symbol: "Token",
      evidence: "import-binding",
    },
  ]);
  // The crate, never the unproven member: its source is not downloaded.
  assert.deepEqual(lookup("calls", "Token::Str"), [
    { ecosystem: "cargo", unit: "serde_test", evidence: "import-binding" },
  ]);
});

test("workspace overrides only withhold the named dependency", async () => {
  for (const override of [
    '[patch.crates-io]\npatched={path="../unreadable"}\n',
    '[replace]\n"https://github.com/rust-lang/crates.io-index#patched@1.0.0"={path="../unreadable"}\n',
  ]) {
    const lookup = await graph(
      {
        "src/lib.rs":
          "fn f(_: other::Type, _: patched::Type, _: std::path::PathBuf) {}",
      },
      {
        "Cargo.toml": manifest(
          "2021",
          '[workspace]\n[dependencies]\nother="1"\npatched="1"\n' + override,
        ),
      },
    );
    assert.deepEqual(lookup("types", "other::Type"), [
      {
        ecosystem: "cargo",
        unit: "other",
        symbol: "Type",
        evidence: "qualified-path",
      },
    ]);
    assert.deepEqual(lookup("types", "patched::Type"), [null]);
    assert.deepEqual(lookup("types", "std::path::PathBuf"), [
      {
        ecosystem: "rust-std",
        unit: "std",
        symbol: "path::PathBuf",
        evidence: "qualified-path",
      },
    ]);
  }
});

test("a third-party trait in scope competes only for the methods its source declares", async (t) => {
  const { pin } = await registrySource(t, [
    [
      "ext",
      "1.0.0",
      {
        "Cargo.toml":
          '[package]\nname="ext"\nversion="1.0.0"\nedition="2021"\n',
        "src/lib.rs":
          "pub trait Helper { fn help(&self) -> u8; }\npub trait Sub: Helper { fn extra(&self); }\npub struct Thing;\npub trait Encode { fn encode(self) -> u8; fn peek(&self) -> u8; }\n" +
          'pub trait Paths { fn path(self) -> u8; }\n#[cfg(doctest)]\ndoc_comment::doctest!("../README.md");\npub struct Temp<F = u8>(F);\nimpl<F> Temp<F> { pub fn path(&self) -> u8 { 0 } pub fn take(self) -> u8 { 0 } }\nimpl Temp<u8> { pub fn new() -> Temp<u8> { Temp(0) } }\npub struct Buf;\nimpl Buf { pub fn new() -> Buf { Buf } pub fn open() -> Option<Self> { None } pub fn size(&self) -> usize { 0 } pub fn with(self, n: u8) -> Self { self } pub fn name(&self) -> Option<&str> { None } }\npub struct Bounded<R>(R);\nimpl<R: Helper> Bounded<R> { pub fn path(&self) -> u8 { 0 } }\npub type Result<T, E = Thing> = core::result::Result<T, E>;\n' +
          // A macro call may add names here, but not a second `Open`.
          "pub mod open { other::make!(); pub trait Open { fn open(&self); } #[other::wrap] pub trait Wrapped { fn w(&self); } }\n" +
          // Its expansion binds no name but what its input holds.
          "#[macro_export] macro_rules! note { ($($t:tt)*) => {{ let _ = format!($($t)*); }}; }\n",
      },
    ],
  ]);
  const lookup = await graph(
    {
      "src/lib.rs": `pub struct Foo;
impl Foo { pub fn len(&self) -> usize { 0 } pub fn help(&self) -> u8 { 0 } }
mod known {
  use ext::{Sub, Thing};
  fn f(s: String, foo: super::Foo) { s.len(); foo.len(); foo.help(); }
}
mod unread {
  use unknown::Thing;
  fn f(s: String) { s.capacity(); }
}
mod reexport { pub use ext::Thing; }
mod generated { unknown::items!(); pub use ext::Sub; }
mod via_trait {
  use crate::generated::Sub;
  fn f(item: super::Foo) { item.len(); item.help(); }
}
mod via {
  use crate::reexport::Thing;
  fn f(mut s: String) -> Option<Thing> { s.truncate(1); None }
}
mod opened {
  use ext::open::Open;
  fn f(s: String) { s.is_empty(); }
}
mod wrapped {
  use ext::open::Wrapped;
  fn f(s: String) { s.as_str(); }
}
mod noted {
  pub fn f(n: u8) -> u8 { ext::note!("x"); let kept = n; kept }
}
mod objects {
  use ext::Encode;
  fn g(h: &dyn Encode, b: Box<dyn Encode>, i: impl Encode, s: &dyn ext::Sub) { h.peek(); b.peek(); i.encode(); s.help(); }
  fn std(e: &dyn std::error::Error, it: &mut dyn Iterator<Item = u8>, d: &dyn std::fmt::Display) { e.source(); it.next(); d.to_string(); }
}
mod inherent {
  fn f(t: ext::Temp, b: ext::Bounded<u8>) { t.path(); t.take(); b.path(); make().path(); }
  fn make() -> ext::Temp { ext::Temp::new() }
  fn built() { ext::Buf::new(); ext::Buf::new().size(); ext::Buf::open().unwrap().size(); ext::Buf::new().with(1).size(); ext::Buf::new().name().is_some(); }
  mod imported {
    use ext::Buf;
    fn f() { Buf::new(); }
  }
  fn r(x: ext::Result<u8>) { x.is_ok(); }
  fn g<P: ext::Helper, Q: Clone>(c: ext::Bounded<P>, e: ext::Bounded<Q>) { c.path(); e.path(); }
  mod competing {
    use ext::Paths;
    fn f(u: ext::Temp) { u.path(); }
  }
}`,
    },
    {
      "Cargo.toml": manifest("2021", '[dependencies]\next="1"\nunknown="1"\n'),
      "Cargo.lock": pin(
        macroLock([
          ["ext", "1.0.0"],
          ["unknown", "1.0.0"],
        ]),
      ),
    },
  );
  assert.equal(lookup("calls", "s.len")[0]?.symbol, "string::String::len");
  assert.deepEqual(lookup("calls", "foo.len"), ["impl Foo::len"]);
  // `Sub` brings its supertrait's `help`, which comes before the autoref.
  assert.deepEqual(lookup("calls", "foo.help"), [null]);
  // The explicit type import survives generated items in other namespaces.
  assert.deepEqual(lookup("calls", "item.len"), ["impl Foo::len"]);
  assert.deepEqual(lookup("calls", "item.help"), [null]);
  // An import whose source is absent may be any trait.
  assert.deepEqual(lookup("calls", "s.capacity"), [null]);
  assert.equal(
    lookup("calls", "s.is_empty")[0]?.symbol,
    "string::String::is_empty",
  );
  // A re-exported dependency struct is no trait: its source says so.
  assert.equal(
    lookup("calls", "s.truncate")[0]?.symbol,
    "string::String::truncate",
  );
  // An attribute macro on the trait itself may rewrite it.
  assert.deepEqual(lookup("calls", "s.as_str"), [null]);
  // A local after a dependency's statement macro that cannot bind it.
  assert.notDeepEqual(lookup("values", "kept"), [null]);
  // A dependency trait object's method, taking `self` as the value is held.
  assert.equal(lookup("calls", "h.peek")[0]?.symbol, "Encode::peek");
  assert.equal(lookup("calls", "i.encode")[0]?.symbol, "Encode::encode");
  // Behind a pointer an extension trait could come first; a supertrait's
  // method is not read from this trait's source.
  assert.deepEqual(lookup("calls", "b.peek"), [null]);
  assert.deepEqual(lookup("calls", "s.help"), [null]);
  // A std trait object's method, from the std table; a blanket method is not.
  assert.equal(lookup("calls", "e.source")[0]?.symbol, "error::Error::source");
  assert.equal(lookup("calls", "it.next")[0]?.symbol, "iter::Iterator::next");
  assert.deepEqual(lookup("calls", "d.to_string"), [null]);
  // A dependency type's inherent method, from an impl for every instance.
  assert.equal(lookup("calls", "t.path")[0]?.symbol, "Temp::path");
  assert.equal(lookup("calls", "t.take")[0]?.symbol, "Temp::take");
  assert.equal(lookup("calls", "make().path")[0]?.symbol, "Temp::path");
  // A dependency type's associated function by path, from its inherent impl;
  // one written for a single instance (`impl Temp<u8>`) is withheld.
  assert.equal(lookup("calls", "ext::Buf::new")[0]?.symbol, "Buf::new");
  assert.equal(lookup("calls", "Buf::new")[0]?.symbol, "Buf::new");
  assert.deepEqual(lookup("calls", "ext::Temp::new"), [null]);
  // Its result has the type its signature writes, in the caller's terms.
  assert.equal(lookup("calls", "ext::Buf::new().size")[0]?.symbol, "Buf::size");
  assert.equal(
    lookup("calls", "ext::Buf::open().unwrap().size")[0]?.symbol,
    "Buf::size",
  );
  // A dependency method's result has its signature's type too.
  assert.equal(
    lookup("calls", "ext::Buf::new().with(1).size")[0]?.symbol,
    "Buf::size",
  );
  assert.equal(
    lookup("calls", "ext::Buf::new().name().is_some")[0]?.symbol,
    "option::Option::is_some",
  );
  // A dependency's alias of a std type has the std type's methods.
  assert.equal(lookup("calls", "x.is_ok")[0]?.symbol, "result::Result::is_ok");
  // A bounded impl's predicates proved by the caller's own bounds.
  assert.equal(lookup("calls", "c.path")[0]?.symbol, "Bounded::path");
  // Bounds unproved, or a trait in scope taking `self` first: withheld.
  assert.deepEqual(lookup("calls", "b.path"), [null]);
  assert.deepEqual(lookup("calls", "e.path"), [null]);
  assert.deepEqual(lookup("calls", "u.path"), [null]);
});

test("without Cargo.lock, no dependency version is chosen without Cargo's resolution", async (t) => {
  await registrySource(t, [
    [
      "ext",
      "1.2.0",
      {
        "Cargo.toml":
          '[package]\nname="ext"\nversion="1.2.0"\nedition="2021"\n',
        "src/lib.rs":
          "pub trait Helper { fn help(&self) -> u8; }\npub struct Thing;\n",
      },
    ],
  ]);
  const lookup = await graph(
    {
      "src/lib.rs": `use ext::{Helper, Thing};
fn f(s: String) { s.len(); }`,
    },
    { "Cargo.toml": manifest("2021", '[dependencies]\next="1"\n') },
  );
  // A cached `ext` is not Cargo's answer for `ext = "1"`: its source is
  // not read, so no version is chosen and no symbol in it is claimed.
  for (const target of lookup("imports", "ext::Thing")) {
    assert.equal(target?.version, undefined);
    assert.equal(target?.symbol, undefined);
  }
});

test("missing packages are fetched on a copy of the manifests; a failed fetch is reported and retried", async (t) => {
  const { pin } = await registrySource(t, [
    [
      "ext",
      "1.0.0",
      {
        "Cargo.toml":
          '[package]\nname="ext"\nversion="1.0.0"\nedition="2021"\n',
        "src/lib.rs": "pub struct Thing;\n",
      },
    ],
  ]);
  // A stand-in cargo: its fetch copies that source into the empty cache.
  const fetched = process.env.CARGO_HOME;
  const bin = await mkdtemp(join(tmpdir(), "pymtheg-cargo-bin-"));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(
    join(bin, "cargo"),
    `#!/bin/sh\necho "$PWD|$*" >> "$PYM_TEST_CARGO_LOG"\nwhile [ "$1" = --config ]; do shift 2; done\n[ "$1" = fetch ] || exit 101\nif [ "$PYM_TEST_CARGO_FAIL" = stale ]; then [ "$2" = --locked ] && { echo "error: cannot update the lock file Cargo.lock because --locked was passed to prevent this" >&2; exit 101; }\nelif [ -n "$PYM_TEST_CARGO_FAIL" ]; then echo "error: failed to download ext" >&2; exit 101; fi\ncp -R '${fetched}/registry' "$CARGO_HOME/"\n`,
  );
  await chmod(join(bin, "cargo"), 0o755);
  // The user's rustc beside it, which Cargo needs to fetch.
  await writeFile(join(bin, "rustc"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "rustc"), 0o755);
  const files = {
    "Cargo.toml": manifest("2021", '[dependencies]\next="1"\n'),
    "Cargo.lock": pin(macroLock([["ext", "1.0.0"]], "0.1.0")),
    "src/lib.rs": "use ext::Thing;\n",
  };
  const root = await mkdtemp(join(tmpdir(), "pymtheg-fetch-"));
  const home = await mkdtemp(join(tmpdir(), "pymtheg-fetch-home-"));
  const store = openSqliteGraphStore(":memory:", "fixture");
  const names = [
    "CARGO_HOME",
    "PATH",
    "PYM_TEST_CARGO_LOG",
    "PYM_TEST_CARGO_FAIL",
    "PYMTHEG_CACHE_HOME",
  ];
  const saved = names.map((name) => process.env[name]);
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(root, path, ".."), { recursive: true });
      await writeFile(join(root, path), text);
    }
    // A failed fetch is reported; the next run, with nothing changed,
    // retries it, and the fetched source is read. A lock that no longer
    // matches its manifest (Cargo refuses --locked) is brought up to date
    // on the copy, as a build would, and the fetched source is read.
    for (const [fail, uses, notices, fetches] of [
      ["1", [], ["dependency-fetch-failed"], ["fetch --locked"]],
      ["", ["imports"], undefined, ["fetch --locked"]],
      [
        "stale",
        ["imports"],
        undefined,
        ["fetch --locked", "fetch --manifest-path"],
      ],
    ]) {
      if (fail === "stale") {
        await rm(join(home, "registry"), { recursive: true, force: true });
        await writeFile(
          join(root, "Cargo.toml"),
          files["Cargo.toml"] + "# changed\n",
        );
      }
      Object.assign(process.env, {
        CARGO_HOME: home,
        PATH: `${bin}${delimiter}${saved[1]}`,
        PYM_TEST_CARGO_LOG: join(bin, "log"),
        PYM_TEST_CARGO_FAIL: fail,
      });
      const report = await indexProject(
        root,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
      );
      assert.deepEqual(
        report.notices?.map((n) => n.code),
        notices,
      );
      assert.deepEqual(
        graphStore.libraryUses(store, "ext", "Thing", 10).map((u) => u.kind),
        uses,
      );
      // Cargo ran on a copy with the project's lock; the checkout is as it was.
      const calls = (await readFile(join(bin, "log"), "utf8"))
        .trim()
        .split("\n")
        .slice(-fetches.length)
        .map((line) => line.split("|"));
      calls.forEach(([cwd, args], i) => {
        // Untrusted, Cargo runs no credential provider.
        const own = "--config registry.global-credential-providers=[] ";
        assert.ok(args.startsWith(own + fetches[i] + " "), args);
        assert.ok(!cwd.startsWith(root) && !args.includes(root), args);
      });
      assert.deepEqual((await readdir(root, { recursive: true })).sort(), [
        "Cargo.lock",
        "Cargo.toml",
        "src",
        "src/lib.rs",
      ]);
    }
    // A committed lock pinning a release the cache never holds stays
    // derived: Cargo brings it up to date on every run. A sync after a source
    // edit reuses that resolution without asking Cargo while the Cargo files
    // and the registry cache are unchanged, and asks again once the cache
    // gains a release. An explicit index asks Cargo again online.
    await writeFile(
      join(root, "Cargo.lock"),
      macroLock([["ext", "1.0.1"]], "0.1.0").replace(
        'version="1.0.1"\n',
        `version="1.0.1"\nchecksum="${"0".repeat(64)}"\n`,
      ),
    );
    const cargoCalls = async () =>
      (await readFile(join(bin, "log"), "utf8")).trim().split("\n").length;
    for (const [refreshDependencies, asked, gained] of [
      [false, 2],
      [false, 0],
      [false, 2, "ext-1.0.2.crate"],
      [undefined, 2],
    ]) {
      if (gained)
        await writeFile(join(home, "registry/cache/index", gained), "newer");
      await appendFile(join(root, "src/lib.rs"), "// edit\n");
      const before = await cargoCalls();
      await indexProject(
        root,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
        refreshDependencies === false ? { refreshDependencies } : {},
      );
      assert.equal(await cargoCalls(), before + asked);
    }
    // Without Cargo.lock, Cargo's offline resolution is kept between runs
    // and asked again once the registry cache changes (cargo-lock-cache.ts).
    await writeFile(
      join(bin, "lock"),
      pin(macroLock([["ext", "1.0.0"]], "0.1.0")),
    );
    await writeFile(
      join(bin, "cargo"),
      `#!/bin/sh\necho "$PWD|$*" >> "$PYM_TEST_CARGO_LOG"\nwhile [ "$1" = --config ]; do shift 2; done\n[ "$1" = generate-lockfile ] || exit 101\ncp '${join(bin, "lock")}' "$(dirname "$4")/Cargo.lock"\n`,
    );
    await rm(join(root, "Cargo.lock"));
    const resolutions = async () =>
      (await readFile(join(bin, "log"), "utf8"))
        .split("\n")
        .filter((line) => line.includes("generate-lockfile")).length;
    // A sync too, once the cache gains a release Cargo now resolves (one
    // without `Thing`): its analysis does not stand on the stored one.
    for (const [registry, asked, uses, sync] of [
      [false, 1, ["imports"]],
      [false, 1, ["imports"]],
      [true, 2, ["imports"]],
      [false, 2, ["imports"], true],
      ["ext-1.1.0", 3, [], true],
    ]) {
      if (registry === true)
        await mkdir(join(home, "registry", "index", "another"), {
          recursive: true,
        });
      if (registry === "ext-1.1.0") {
        const archive = "ext-1.1.0 archive";
        await writeFile(
          join(home, "registry/cache/index/ext-1.1.0.crate"),
          archive,
        );
        const source = join(home, "registry/src/index/ext-1.1.0");
        await mkdir(join(source, "src"), { recursive: true });
        await writeFile(join(source, ".cargo-ok"), "");
        await writeFile(
          join(source, "Cargo.toml"),
          '[package]\nname="ext"\nversion="1.1.0"\nedition="2021"\n',
        );
        await writeFile(join(source, "src/lib.rs"), "pub struct Other;\n");
        await writeFile(
          join(bin, "lock"),
          macroLock([["ext", "1.1.0"]], "0.1.0").replace(
            'version="1.1.0"\n',
            `version="1.1.0"\nchecksum="${createHash("sha256").update(archive).digest("hex")}"\n`,
          ),
        );
      }
      // An edit, so the analysis (and Cargo's part in it) runs.
      await appendFile(join(root, "src/lib.rs"), "// edit\n");
      await indexProject(
        root,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
        sync ? { refreshDependencies: false } : {},
      );
      assert.equal(await resolutions(), asked);
      assert.deepEqual(
        graphStore.libraryUses(store, "ext", "Thing", 10).map((u) => u.kind),
        uses,
      );
    }
    // A crate with no registry dependency asks Cargo nothing and keeps
    // nothing in the user's cache.
    const keptFolder = join(
      process.env.PYMTHEG_CACHE_HOME,
      "rust-derived-locks",
    );
    const keptNow = async () =>
      (await readdir(keptFolder).catch(() => [])).length;
    const unasked = [await keptNow(), await cargoCalls()];
    await writeFile(join(root, "Cargo.toml"), manifest("2021", ""));
    await writeFile(join(root, "src/lib.rs"), "pub struct Own;\n");
    await indexProject(
      root,
      languageRegistry([rust]),
      graphStore.graphStorage(store),
    );
    assert.deepEqual([await keptNow(), await cargoCalls()], unasked);
    // The kept dependency facts, through the index: this build's folder is
    // stamped as used and stays; another build's, unused for more than a
    // week, goes (eight days on, from the stamp's own time).
    const factsRoot = join(
      process.env.PYMTHEG_CACHE_HOME,
      "rust-dependency-facts",
    );
    const builds = async () =>
      (await readdir(factsRoot)).filter((name) => !name.startsWith("."));
    const [build] = await builds();
    const stamp = (await stat(join(factsRoot, build, ".used"))).mtimeMs;
    const stale = async (cache) => {
      const folder = join(cache, "rust-dependency-facts", "0".repeat(24));
      await mkdir(join(folder, "checksum"), { recursive: true });
      await writeFile(join(folder, ".used"), "");
      await utimes(join(folder, ".used"), new Date(stamp), new Date(stamp));
    };
    let edits = 0;
    const editAndIndex = async () => {
      pruneHooks.forget();
      // A declaration, so the analysis (and its dependency sources) runs.
      await appendFile(join(root, "src/lib.rs"), `pub struct E${++edits};\n`);
      await indexProject(
        root,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
      );
    };
    await stale(process.env.PYMTHEG_CACHE_HOME);
    const clock = pruneHooks.now;
    pruneHooks.now = () => stamp + 8 * 24 * 60 * 60 * 1000;
    try {
      await editAndIndex();
      assert.deepEqual(await builds(), [build]);
      // A cache folder reaching into the checkout (through a linked parent)
      // is not used: nothing is kept, read back or removed there.
      await symlink(root, join(home, "checkout"));
      process.env.PYMTHEG_CACHE_HOME = join(home, "checkout", "cache");
      await stale(join(root, "cache"));
      const inside = async () =>
        (await readdir(join(root, "cache"), { recursive: true })).sort();
      const before = await inside();
      await editAndIndex();
      assert.deepEqual(await inside(), before);
    } finally {
      pruneHooks.now = clock;
    }
  } finally {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
    graphStore.close(store);
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test("a package pinned by two lockfiles reads its dependencies through the importer's", async (t) => {
  const { pin } = await registrySource(t, [
    [
      "ext",
      "1.0.0",
      {
        "Cargo.toml":
          '[package]\nname="ext"\nversion="1.0.0"\nedition="2021"\n[dependencies]\ninner="1"\n',
        "src/lib.rs": "pub use inner::Thing;\n",
      },
    ],
    [
      "inner",
      "1.0.0",
      {
        "Cargo.toml":
          '[package]\nname="inner"\nversion="1.0.0"\nedition="2021"\n',
        "src/lib.rs": "pub struct Thing;\n",
      },
    ],
    [
      "inner",
      "2.0.0",
      {
        "Cargo.toml":
          '[package]\nname="inner"\nversion="2.0.0"\nedition="2021"\n',
        "src/lib.rs": "pub struct Other;\n",
      },
    ],
  ]);
  // A separate workspace in the checkout pins `ext` with another `inner`.
  const lookup = await graph(
    { "src/lib.rs": "use ext::Thing;\n" },
    {
      "Cargo.toml": manifest("2021", '[dependencies]\next="1"\n'),
      "Cargo.lock": pin(
        macroLock([["ext", "1.0.0", ["inner", "1.0.0"]]], "0.1.0"),
      ),
      "tool/Cargo.toml":
        '[package]\nname="tool"\nversion="0.1.0"\nedition="2021"\n[dependencies]\next="1"\n[workspace]\n',
      "tool/Cargo.lock": pin(
        macroLock([["ext", "1.0.0", ["inner", "2.0.0"]]], "0.1.0"),
      ),
    },
  );
  assert.equal(lookup("imports", "ext::Thing")[0]?.unit, "ext");
});

test("a dependency module its own impl macros open still names what it declares, unless a proc macro is reachable", async (t) => {
  // An impl-generating local macro, a feature-gated attribute, and a type
  // whose name also appears inside the macro's impl body.
  const crate = (name) => ({
    "Cargo.toml": `[package]\nname="${name}"\nversion="1.0.0"\nedition="2021"\n`,
    "src/lib.rs":
      "pub trait Helper { type Out; }\npub struct Out;\nimpl Out { pub fn make(&self) -> u8 { 0 } }\n" +
      "macro_rules! helper { ($t:ident) => { impl Helper for $t { type Out = u8; } }; }\nhelper!(u8);\n" +
      "macro_rules! made { ($t:ident) => { pub struct $t; }; }\nmade!(Made);\n" +
      '#[cfg_attr(feature = "tag", tagged_impl::tag)]\npub fn tagged() {}\n',
  });
  const { pin } = await registrySource(t, [
    ["plain", "1.0.0", crate("plain")],
    ["tagged", "1.0.0", crate("tagged")],
    [
      "tagged-impl",
      "1.0.0",
      {
        "Cargo.toml":
          '[package]\nname="tagged-impl"\nversion="1.0.0"\nedition="2021"\n[lib]\nproc-macro=true\n',
        "src/lib.rs": "",
      },
    ],
  ]);
  const lookup = await graph(
    {
      "src/lib.rs": `mod a { use plain::{Made, Out}; fn f(o: &Out) -> u8 { o.make() } }
mod b { use tagged::Out; fn f(o: &Out) -> u8 { o.make() } }`,
    },
    {
      "Cargo.toml": manifest("2021", '[dependencies]\nplain="1"\ntagged="1"\n'),
      "Cargo.lock": pin(
        macroLock([
          ["plain", "1.0.0"],
          ["tagged", "1.0.0", ["tagged-impl", "1.0.0"]],
        ]),
      ),
    },
  );
  const symbols = (kind, name) =>
    lookup(kind, name).map((target) => target?.symbol ?? null);
  // `Out` inside the macro's impl body binds no module name.
  assert.deepEqual(symbols("imports", "plain::Out"), ["Out"]);
  assert.deepEqual(symbols("calls", "o.make"), ["Out::make", null]);
  // A name the macro emits at item level stays unsettled.
  assert.deepEqual(symbols("imports", "plain::Made"), [null]);
  // With a proc-macro crate reachable, an attribute there may be a macro.
  assert.deepEqual(symbols("imports", "tagged::Out"), [null]);
});
