// SPDX-License-Identifier: MIT
// Macro scope inside the checkout: a macro or attribute that may generate a
// name withholds links to that name; one proven not to leaves them definite.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { RustResolver } from "../dist/graph/languages/rust/resolve-state.js";
import { setUpResolver } from "../dist/graph/languages/rust/resolve.js";
import { decideLinks } from "../dist/graph/languages/rust/resolve-decide.js";
import { graph, observe } from "./rust-graph-harness.ts";
import { graph as sourceGraph, pkg } from "./rust-source-graph.ts";

const proved = (target) => ({ target, assumes: [] });
const manifestWith = (dependencies) =>
  `[package]\nname="app"\nversion="0.0.0"\nedition="2021"\n[dependencies]\n${dependencies}`;
async function projectObservations(sources, manifest, manifests = []) {
  const g = await graph(
    sources,
    Object.fromEntries([["Cargo.toml", manifest], ...manifests]),
    {},
    { clean: true },
  );
  return (path) => observe(g, path);
}
/** Index src/lib.rs (plus support files) and observe it. */
async function observations(text, dependencies = "", support = {}) {
  const parts = Object.entries(support);
  return (
    await projectObservations(
      Object.fromEntries([
        ["src/lib.rs", text],
        ...parts.filter(([name]) => name.endsWith(".rs")),
      ]),
      manifestWith(dependencies),
      parts.filter(([name]) => /Cargo\.(?:toml|lock)$/.test(name)),
    )
  )("src/lib.rs");
}
test("Rust macro impls with fixed item boundaries cannot introduce a sibling name", async () => {
  const at = await observations(
    await readFile(
      new URL("fixtures/graph-rust-c34/src/lib.rs", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    at("types", "Option", "// generic impls"),
    proved("option::Option"),
  );
  assert.deepEqual(
    at("types", "Option", "// tuple impl"),
    proved("option::Option"),
  );
  for (const marker of [
    "// named sibling",
    "// injected sibling",
    "// opaque separator",
    "// nested export",
    "// exported macro",
  ])
    assert.deepEqual(at("types", "Option", marker), proved(null), marker);
});

test("Rust derive identity follows the macro namespace and its imports", async () => {
  const at = await observations(
    `
    mod trait_import {
      use std::fmt::Debug;
      #[derive(Debug)]
      struct Item;
      fn sibling() -> Option<u8> { None } // trait and derive
    }
    mod type_import {
      mod export { pub struct Debug; }
      use export::Debug;
      #[derive(Debug)]
      struct Item;
      fn sibling() -> Option<u8> { None } // type only
    }
    mod local_glob {
      mod export { pub struct Debug; }
      use export::*;
      #[derive(Debug)]
      struct Item;
      fn sibling() -> Option<u8> { None } // glob has type only
    }
    mod external_import {
      use facade::Debug;
      #[derive(Debug)]
      struct Item;
      fn sibling() -> Option<u8> { None } // foreign explicit derive
    }
  `,
    'facade = "1"',
  );
  for (const marker of [
    "// trait and derive",
    "// type only",
    "// glob has type only",
  ])
    assert.deepEqual(at("types", "Option", marker), proved("option::Option"));
  assert.deepEqual(
    at("types", "Option", "// foreign explicit derive"),
    proved(null),
  );
});

test("standard test and tool attributes have their own lookup rules", async () => {
  const at = await observations(
    `
    mod test_binding {
      macro_rules! test { () => {} }
      #[test]
      fn case() {}
      fn sibling() -> Option<u8> { None } // bang macro named test
    }
    mod test_import {
      use facade::test;
      #[test]
      fn case() {}
      fn sibling() -> Option<u8> { None } // possible external attribute
    }
    mod derive_attribute_import {
      use facade::derive;
      #[derive(Debug)]
      struct Item;
      fn sibling() -> Option<u8> { None } // rebound derive attribute
    }
    mod tool_binding {
      macro_rules! bounded { () => { const OTHER: u8 = 0; } }
      bounded!();
      #[rustfmt::skip]
      struct Item;
      fn sibling() -> Option<u8> { None } // tool name
    }
    mod tool_import {
      use facade as rustfmt;
      #[rustfmt::skip]
      struct Item;
      fn sibling() -> Option<u8> { None } // rebound tool name
    }
  `,
    'facade = "1"',
  );
  assert.deepEqual(
    at("types", "Option", "// bang macro named test"),
    proved("option::Option"),
  );
  assert.deepEqual(
    at("types", "Option", "// possible external attribute"),
    proved(null),
  );
  assert.deepEqual(
    at("types", "Option", "// rebound derive attribute"),
    proved(null),
  );
  assert.deepEqual(
    at("types", "Option", "// tool name"),
    proved("option::Option"),
  );
  assert.deepEqual(at("types", "Option", "// rebound tool name"), proved(null));
});

test("macro output cannot change names rustc resolves before expansion", async () => {
  // rustc rejects an expanded binding that competes with one found
  // otherwise (E0659), and an expanded unit struct or constant named like a
  // `mut`, `ref` or `@` binding (E0530). A plain binding can become a path
  // pattern, so it stays withheld, unless its declared type is one no
  // irrefutable path pattern can have (a primitive, `&mut T`, a type
  // parameter, `impl Trait`).
  const at = await observations(
    `
    mod opaque {
      unknown!();
      fn own() -> u8 { 1 }
      #[derive(Debug)]
      struct Item;
      #[rustfmt::skip]
      fn skipped() -> u8 { own() } // tool attribute
      #[test]
      fn case() { assert_eq!(own(), 1); } // test attribute
      fn locals<T>(plain: u8, mut fresh: u8, item: Item, g: T, m: &mut u8) -> u8 {
        let map = |n: u8| n + 1;
        let untyped = fresh;
        fresh = fresh + plain + map(untyped); // locals
        let _ = (item, g, m); // typed params
        let again = fresh;
        let again = again + 1;
        let fresh = fresh + 1;
        fresh + again // shadowing locals
      }
      fn statements() -> u8 {
        let mut early = 1;
        logged!();
        let mut late = early; // macro between
        late = late + 1;
        late // macro before
      }
    }
    mod glob {
      mod inner { pub struct Unit; }
      use inner::*;
      #[derive(Clone)]
      struct Item;
      fn f(plain: u8) -> u8 { plain } // beside a glob
    }
  `,
    'facade = "1"',
  );
  assert.deepEqual(
    at("macros", "Debug", "#[derive(Debug)]"),
    proved("#[derive(fmt::Debug)]"),
  );
  assert.deepEqual(
    at("calls", "own", "// tool attribute"),
    proved("opaque::own"),
  );
  assert.deepEqual(
    at("calls", "own", "// test attribute"),
    proved("opaque::own"),
  );
  assert.deepEqual(
    at("macros", "assert_eq", "// test attribute"),
    proved("assert_eq!"),
  );
  assert.deepEqual(
    at("values", "fresh", "// locals"),
    proved("opaque::locals"),
  );
  assert.deepEqual(
    at("values", "plain", "// locals"),
    proved("opaque::locals"),
  );
  assert.deepEqual(
    at("local-calls", "map", "// locals"),
    proved("opaque::locals"),
  );
  assert.deepEqual(at("values", "untyped", "// locals"), proved(null));
  assert.deepEqual(at("values", "item", "// typed params"), proved(null));
  for (const name of ["g", "m"])
    assert.deepEqual(
      at("values", name, "// typed params"),
      proved("opaque::locals"),
      name,
    );
  // A plain `let` written where the name already means a `mut` local is a
  // binding too; one shadowing a plain `let` is not proved.
  assert.deepEqual(
    at("values", "fresh", "// shadowing locals"),
    proved("opaque::locals"),
  );
  assert.deepEqual(at("values", "again", "// shadowing locals"), proved(null));
  // A statement macro before a `mut` binding cannot change it; one between
  // the binding and the reference might write a binding of the name.
  assert.deepEqual(at("values", "early", "// macro between"), proved(null));
  assert.deepEqual(
    at("values", "late", "// macro before"),
    proved("opaque::statements"),
  );
  assert.deepEqual(
    at("values", "plain", "// beside a glob"),
    proved("glob::f"),
  );
  // A `use` head naming a workspace crate, beside an unknown attribute macro.
  const files = await projectObservations(
    {
      "w/src/lib.rs":
        "pub struct Block; impl Block { pub fn new() -> Self { Block } }",
      "src/lib.rs": `
        mod widgets {
          pub use w::Block; // crate head
          #[facade::unstable]
          pub fn later() {}
        }
        pub fn run() { let _ = widgets::Block::new(); } // type path
      `,
    },
    manifestWith('w = { path = "w" }\nfacade = "1"'),
    [
      [
        "w/Cargo.toml",
        '[package]\nname="w"\nversion="0.0.0"\nedition="2021"\n',
      ],
    ],
  );
  const lib = files("src/lib.rs");
  assert.deepEqual(
    lib("imports", "w::Block", "// crate head"),
    proved("Block"),
  );
  assert.deepEqual(
    lib("calls", "widgets::Block::new", "// type path"),
    proved("impl Block::new"),
  );
});

test("the built-in test attribute is established through a parent glob", async () => {
  const at = await observations(
    `
    mod exported { pub use bangs::test; }
    pub use exported::*;
    mod tests {
      use super::*;
      #[test]
      fn case() {}
      fn sibling() -> Option<u8> { None } // parent glob
    }
    `,
    'bangs = "1"',
  );
  assert.deepEqual(
    at("types", "Option", "// parent glob"),
    proved("option::Option"),
  );
  const files = await projectObservations(
    {
      "src/lib.rs": "pub use bangs::test; mod tests;",
      "src/tests.rs": `
        use super::*;
        #[test]
        fn case() {}
        fn sibling() -> Option<u8> { None } // separate parent glob
      `,
    },
    '[package]\nname="app"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nbangs="1"\n',
  );
  assert.deepEqual(
    files("src/tests.rs")("types", "Option", "// separate parent glob"),
    proved("option::Option"),
  );
});

test("a self-qualified macro can resolve through a captured glob", async () => {
  const at = await observations(`
    mod checks {
      mod exported {
        macro_rules! bounded { () => { const OTHER: u8 = 0; } }
        pub(crate) use bounded as Name;
      }
      use exported::*;
      fn caller() -> u8 {
        self::Name!(); // self-qualified macro
        OTHER
      }
    }
  `);
  assert.deepEqual(
    at("macros", "self::Name", "// self-qualified macro"),
    proved("checks::exported::bounded"),
  );
});

test("an uncaptured glob without an outer macro binding leaves scope open", async () => {
  const at = await observations(
    `
    mod checks {
      use facade::*;
      #[derive(Alternative)]
      struct Item;
      fn sibling() -> Option<u8> { None } // uncaptured glob
    }
  `,
    'facade = "1"',
  );
  assert.deepEqual(at("types", "Option", "// uncaptured glob"), proved(null));
});

test("a captured macro-use reexport has to compete in the attribute namespace", async () => {
  const source = `
    #[macro_use]
    extern crate exports;
    #[derive(Debug)]
    struct Item;
    fn sibling() -> Option<u8> { None } // beside derive
  `;
  const manifest =
    '[package]\nname="exports"\nversion="0.0.0"\nedition="2021"\n';
  const captured = await observations(
    source,
    'exports = { path = "exports" }',
    {
      "exports/Cargo.toml": manifest,
      "exports/src/lib.rs": "#[macro_export] macro_rules! Debug { () => {} }",
    },
  );
  const unknown = await observations(source, 'exports = "1"');
  assert.deepEqual(
    captured("types", "Option", "// beside derive"),
    proved("option::Option"),
  );
  assert.deepEqual(
    unknown("types", "Option", "// beside derive"),
    proved(null),
  );
});

test("local macro item names include literal and forwarded metavariable names", async () => {
  const at = await observations(
    await readFile(
      new URL("fixtures/graph-rust-macro-scope/src/lib.rs", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(
    at("calls", "outside", "unrelated checkout"),
    proved("outside"),
  );
  assert.deepEqual(
    at("types", "Option", "unrelated library"),
    proved("option::Option"),
  );
  assert.deepEqual(at("types", "Option", "generated type"), proved(null));
  assert.deepEqual(at("calls", "outside", "generated function"), proved(null));
  assert.deepEqual(at("types", "Option", "generated keyword"), proved(null));
  assert.deepEqual(at("types", "Option", "omitted repetition"), proved(null));
  assert.deepEqual(at("calls", "outside", "foreign declaration"), proved(null));
  assert.deepEqual(at("types", "Option", "// absolute include"), proved(null));
  assert.deepEqual(
    at("values", "LAZY", "// wrapped thread-local"),
    proved(null),
  );
  assert.deepEqual(
    at("values", "LAZY", "// direct thread-local"),
    proved(null),
  );
  assert.deepEqual(
    at("types", "Option", "// unrelated thread-local"),
    proved("option::Option"),
  );
  assert.deepEqual(
    at("types", "Option", "// unrelated direct"),
    proved("option::Option"),
  );
  assert.deepEqual(
    at("types", "Option", "// explicit defining crate"),
    proved("option::Option"),
  );
});

test("standard expression macros have no output items, but include stays opaque", async () => {
  const at = await observations(`
    fn pure() {
      std::concat!("a", "b");
      include_str!("notes.txt");
      let _: Option<u8> = None; // proven
    }
    fn included() {
      include!("items.rs");
      let _: Option<u8> = None; // opaque
    }
  `);
  assert.deepEqual(
    at("types", "Option", "// proven"),
    proved("option::Option"),
  );
  assert.deepEqual(at("types", "Option", "// opaque"), proved(null));
});

async function sharedMacroFixture(name, paths) {
  const dir = new URL(
    `fixtures/graph-rust-macro-scope/${name}/`,
    import.meta.url,
  );
  const sources = Object.fromEntries(
    await Promise.all(
      paths.map(async (path) => [
        path,
        await readFile(new URL(path, dir), "utf8"),
      ]),
    ),
  );
  const manifest = await readFile(new URL("Cargo.toml", dir), "utf8");
  return projectObservations(sources, manifest);
}

/** Name lookups to decide every link when `programs` tests share `common`. */
async function sharedModuleLookups(programs) {
  const sources = {
    "tests/common/mod.rs": "pub mod process;pub mod named;pub mod glob;",
    "tests/common/process.rs": "pub mod unix{pub struct Guard;}",
    "tests/common/named.rs":
      "use super::process::unix::Guard;pub fn run(_:Guard){}",
    "tests/common/glob.rs":
      "use super::process::*;use super::process::unix::*;pub fn run(_:Guard){}",
  };
  for (let i = 0; i < programs; i++)
    sources[`tests/p${i}.rs`] =
      "mod common;fn t(){common::named::run(common::process::unix::Guard)}";
  const g = await sourceGraph(sources);
  g.one("Guard", "unix::Guard", "types");
  const st = new RustResolver({
    projectId: "rust-test",
    files: g.files,
    contextFiles: [{ path: "Cargo.toml", text: pkg("app"), status: "clean" }],
    symbols: g.symbols,
    links: g.links,
  });
  setUpResolver(st);
  // Every name lookup asks the memo once.
  const get = st.memo.get.bind(st.memo);
  let lookups = 0;
  st.memo.get = (key) => (lookups++, get(key));
  decideLinks(st);
  return lookups;
}

test("$crate in a macro in a module shared by two crates is not one crate's", async () => {
  for (const [name, paths, shared, single] of [
    [
      "lib-and-bin",
      ["src/lib.rs", "src/main.rs", "src/shared.rs", "src/single_owner.rs"],
      "src/shared.rs",
      "src/single_owner.rs",
    ],
    [
      "integration-tests",
      [
        "tests/first.rs",
        "tests/second.rs",
        "tests/common/mod.rs",
        "tests/single_owner/mod.rs",
      ],
      "tests/common/mod.rs",
      "tests/single_owner/mod.rs",
    ],
  ]) {
    const at = await sharedMacroFixture(name, paths);
    assert.deepEqual(
      at(shared)("types", "Option", "// observed"),
      proved(null),
    );
    assert.deepEqual(
      at(single)("types", "Option", "// observed"),
      proved("option::Option"),
    );
  }
  // `crate` in a shared file is each program: a path from one reaches only
  // its own items, and a link in the file itself those of both.
  const program =
    "mod common;mod backend{pub fn connect(){}}fn t(){common::prelude::connect();common::direct::connect()}";
  const g = await sourceGraph({
    "tests/common/mod.rs":
      "pub mod prelude{pub use crate::backend::*;}pub mod direct{pub use crate::backend::connect;}pub fn dial(){crate::backend::connect()}",
    "tests/first.rs": program,
    "tests/second.rs": program,
  });
  const files = (name) =>
    g.targets(name).map((found) => found.map(({ file }) => file).sort());
  for (const name of ["common::prelude::connect", "common::direct::connect"])
    assert.deepEqual(files(name).sort(), [
      ["tests/first.rs"],
      ["tests/second.rs"],
    ]);
  assert.deepEqual(files("crate::backend::connect"), [
    ["tests/first.rs", "tests/second.rs"],
  ]);
  // Each further program costs the same: a path is looked up in its own
  // crate, not in every crate that has the file (that grew with the cube).
  const [three, six, nine] = [
    await sharedModuleLookups(3),
    await sharedModuleLookups(6),
    await sharedModuleLookups(9),
  ];
  assert.ok(three > 0);
  assert.equal(nine - six, six - three);
});
