// SPDX-License-Identifier: MIT
// Library targets named from rust-analyzer: a method is credited to a library
// owner only when the impl's structure proves it, never from a name's spelling.
import "./isolated-config.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import { parseSymbol } from "../dist/graph/languages/rust/scip.js";
import {
  joinScip,
  libraryPath,
} from "../dist/graph/languages/rust/toolchain-join.js";
import { openDependencySources } from "../dist/graph/languages/rust/dependency-source.js";
import { isDeclaredTrait } from "../dist/graph/languages/rust/trait-paths.js";
import { openLibraryImpls } from "../dist/graph/languages/rust/library-impls.js";
import { toolchainState } from "../dist/graph/command-toolchain.js";
import * as graphStore from "../dist/graph/store.js";

const symbol = (crate, tail) =>
  `rust-analyzer cargo ${crate} ${["core", "alloc"].includes(crate) ? "https://github.com/rust-lang/rust/library/" + crate : "0.1.0"} ${tail}`;
const path = (crate, tail) => libraryPath(parseSymbol(symbol(crate, tail)));

test("library owner paths follow impl structure; anything unprovable is unnamed", () => {
  for (const [crate, tail, expected] of [
    ["dep", "impl#[X]named().", "X::named"],
    ["dep", "impl#[Value]named().", "Value::named"],
    ["dep", "inner/impl#[`Item<Value>`][Go]go().", "<inner::Item as Go>::go"],
    ["core", "slice/impl#[`[T]`]iter().", "slice::[T]::iter"],
    ["alloc", "slice/impl#[`[T]`]to_vec().", "slice::[T]::to_vec"],
    ["core", "other/impl#[`[E]`]iter().", "other::[E]::iter"],
    [
      "alloc",
      "slice/impl#[`[u8]`]to_ascii_uppercase().",
      "slice::[u8]::to_ascii_uppercase",
    ],
    ["core", "array/impl#[`[T; N]`]map().", "array::[T; N]::map"],
    ["core", "slice/impl#[`[T; N]`]map().", "slice::[T; N]::map"],
    [
      "core",
      "nested/items/impl#[`[E; L]`]get().",
      "nested::items::[E; L]::get",
    ],
    ["core", "array/impl#[`[T; N]`][Go]go().", undefined],
    ["core", "array/impl#[`[T; N]`]map().[", undefined],
    ["dep", "array/impl#[`[T; N]`]map().", undefined],
    ["core", "inner/impl#[`*mut E`][Go]go().", undefined],
    ["core", "inner/impl#[`*const E`]add().[", undefined],
    ["dep", "inner/impl#[`*const E`]add().", undefined],
    ["alloc", "vec/impl#[`Vec<T, A>`]capacity().", "vec::Vec::capacity"],
    ["dep", "impl#[`Bag<T>`][Probe]run().", "<Bag as Probe>::run"],
    // A trait impl for a bare parameter is a blanket, whatever its name.
    ["dep", "impl#[T][Go]go().", undefined],
    ["dep", "impl#[Value][Go]go().", undefined],
    ["dep", "impl#[u32][Go]go().", undefined],
    // An associated type or reference can still depend on a parameter.
    ["dep", "impl#[`Value::Item`][Go]go().", undefined],
    ["dep", "impl#[`&Value`][Go]go().", undefined],
    // Only a direct inherent method on a verified slice owner.
    ["core", "slice/impl#[`[T;]`]iter().", undefined],
    ["core", "slice/impl#[`&[T]`]iter().", undefined],
    ["dep", "other/impl#[`[u8]`]iter().", undefined],
    ["core", "slice/impl#[`[T]`][Clone]clone().", undefined],
    ["core", "slice/impl#[`[T]`]Item#", undefined],
    ["std", "slice/impl#[`[T]`]iter().", undefined],
    // Malformed descriptors.
    ["core", "slice/impl#[`[T]`]iter(", undefined],
    ["core", "slice/impl#[`[T]`]iter().[", undefined],
  ])
    assert.equal(path(crate, tail), expected, `${crate} ${tail}`);
  // Whether an impl's trait is the one a call was answered with.
  const declared = "toolchain-declaring-path";
  for (const [named, answer, expected] of [
    ["std fmt::Write qualified-path", "core fmt::Write", true],
    ["std iter::Iterator", "core iter::traits::iterator::Iterator", true],
    ["std fmt::Write", "std io::Write", false],
    ["std fmt::Write", "dep Write", false],
    ["std iter::Iterator", "core iter::moved::Iterator", undefined],
    ["dep Go", "dep Go", true],
    // A re-export, or another trait.
    ["dep Go", "dep inner::Go", undefined],
    ["dep Go", "dep_core Go", undefined],
    [`dep Go ${declared}`, "dep inner::Go", false],
  ]) {
    const library = (text, evidence) => {
      const [unit, symbol, given] = text.split(" ");
      return {
        ecosystem: ["std", "core"].includes(unit) ? "rust-std" : "cargo",
        unit,
        symbol,
        evidence: given ?? evidence,
      };
    };
    assert.equal(
      isDeclaredTrait(
        library(named, "qualified-path"),
        library(answer, declared),
        named.includes("Iterator") ? "next" : "write_fmt",
      ),
      expected,
      `${named}, ${answer}`,
    );
  }
});

test("the library's source tells an impl's type from its type parameter", async () => {
  const sysroot = await mkdtemp(join(tmpdir(), "pym-impls-"));
  try {
    const library = join(sysroot, "lib/rustlib/src/rust/library");
    for (const [file, text] of [
      ["core/src/lib.rs", "pub mod convert;\ncfg_pick! { mod hidden; }"],
      [
        "core/src/convert/mod.rs",
        `mod num;
/// impl<Celsius> From<u8> for Celsius
const impl<T, U: ~const From<T>> Into<U> for T { fn into(self) -> U { U::from(self) } }
const impl<T> From<T> for T { fn from(t: T) -> T { t } }
impl<T> From<!> for T { fn from(t: !) -> T { t } }
impl<Celsius> Other for Vec<Celsius> { fn other() { let a = '"'; } }
impl<const N: usize> From<[u8; N]> for Celsius { fn from(t: [u8; N]) -> Self { r#"}"#; Self } }
impl From<u8> for units::Celsius { fn from(t: u8) -> Self { Self } }
impl<T: Units> Named for T::Unit { fn named() {} }
impl Named for units::Unit { fn named() {} }
#[derive(Clone, fmt::Debug)] pub struct Celsius;
const _: () = { impl<T> Extra for T { fn extra(&self) {} } };
`,
      ],
      [
        "core/src/convert/num.rs",
        `macro_rules! widen { ($a:ty => $b:ty) => { impl From<$a> for $b { fn from(a: $a) -> $b { other!(a) } } } }
macro_rules! blanket { ($x:ident) => { impl<$x> Tr for $x { fn tr() {} } } }
widen!(u8 => u16);
mod made { blanket!(W); }
mod unread { elsewhere!(W); }
`,
      ],
      ["core/src/hidden.rs", "impl Tr for W { fn tr() {} }"],
    ]) {
      await mkdir(join(library, file, ".."), { recursive: true });
      await writeFile(join(library, file), text);
    }
    const calls = [
      ["convert/impl#[T][`Into<U>`]into().", "convert::<T as Into<U>>::into"],
      ["convert/impl#[T][`From<T>`]from().", "convert::<T as From<T>>::from"],
      ["convert/impl#[T][Extra]extra().", "convert::<T as Extra>::extra"],
      [
        "convert/impl#[Celsius][`From<[u8; N]>`]from().",
        "<convert::Celsius as From>::from",
      ],
      [
        "convert/impl#[`units::Celsius`][`From<u8>`]from().",
        "<convert::Celsius as From>::from",
      ],
      [
        "convert/impl#[Celsius][Debug]fmt().",
        "<convert::Celsius as Debug>::fmt",
      ],
      [
        "convert/num/impl#[u16][`From<u8>`]from().",
        "<convert::num::u16 as From>::from",
      ],
      // The file where Rust looks for a module some macro declares.
      ["hidden/impl#[W][Tr]tr().", "<hidden::W as Tr>::tr"],
      // Which of the two is not said, or a macro may have written it.
      ["convert/impl#[`T::Unit`][Named]named()."],
      ["convert/num/made/impl#[W][Tr]tr()."],
      ["convert/num/unread/impl#[W][Tr]tr()."],
      ["hidden/impl#[W][Other]other()."],
      ["absent/impl#[W][Tr]tr()."],
    ].map(([tail, expected]) => [symbol("core", tail), expected]);
    // A package no lockfile pins has no source to ask.
    calls.push(["rust-analyzer cargo foreign 1.0.0 impl#[T][Tr]tr()."]);
    const name = (symbol) => /(\w+)\(\)\.$/.exec(symbol)[1];
    const text = calls.map(([symbol]) => `x.${name(symbol)}()`).join("\n");
    const documents = [
      {
        path: "src/lib.rs",
        occurrences: calls.map(([symbol], line) => ({
          range: [line, 2, line, 2 + name(symbol).length],
          symbol,
          roles: 0,
        })),
      },
    ];
    let start = 0;
    const links = calls.map(([symbol]) => {
      const end = start + 2 + name(symbol).length;
      const range = { start, end };
      start = end + 3;
      return { kind: "calls", targetName: `x.${name(symbol)}`, range };
    });
    const joined = joinScip(
      documents,
      [
        {
          path: "src/lib.rs",
          text,
          symbolIds: [],
          result: { symbols: [], links },
        },
      ],
      {
        procMacroPackages: [],
        libraryImpls: openLibraryImpls(
          openDependencySources({ home: sysroot, checksums: {}, links: {} }),
          sysroot,
        ),
      },
      true,
    );
    const answers = joined.libraryAnswers.get("src/lib.rs");
    assert.deepEqual(
      calls.map(([symbol], index) => [symbol, answers.get(index)?.symbol]),
      calls.map(([symbol, expected]) => [symbol, expected]),
    );
    assert.equal(joined.counts["unapplied:library-owner-unproven"], 6);
    // An import of a module, or a glob of one, leads to it, but not where the
    // file has another use for the name: a macro can come with the module.
    const uses = [
      ["imports", "std::fs", "fs"],
      ["imports", "std::env", "env"],
      ["imports", "std::io::*", "io"],
      ["calls", "fs::read"],
      ["macros", "env"],
      ["imports", "std::fmt", "fmt"],
      ["macros", "tap!(fmt)"],
    ];
    let line = 0;
    const imports = joinScip(
      [
        {
          path: "src/lib.rs",
          occurrences: uses.flatMap(([, , module], at) =>
            module
              ? {
                  range: [at, 5, at, 5 + module.length],
                  symbol: symbol("core", `${module}/`),
                  roles: 0,
                }
              : [],
          ),
        },
      ],
      [
        {
          path: "src/lib.rs",
          text: uses.map(([, written]) => written).join("\n"),
          symbolIds: [],
          result: {
            symbols: [],
            links: uses.map(([kind, targetName]) => {
              const range = { start: line, end: line + targetName.length };
              line = range.end + 1;
              return { kind, targetName, range };
            }),
          },
        },
      ],
      { procMacroPackages: [] },
    ).libraryAnswers.get("src/lib.rs");
    assert.deepEqual(
      uses.map((_, index) => imports.get(index)?.symbol),
      ["fs", undefined, "io", ...Array(4).fill(undefined)],
    );
  } finally {
    await rm(sysroot, { recursive: true, force: true });
  }
});

test("a crate named from a package below the root is the checkout's own by its path, never by its name and version", () => {
  const text = "helper();";
  const answer = (version) => {
    const symbol = `rust-analyzer cargo app ${version} util/helper().`;
    const joined = joinScip(
      [
        {
          path: "samples/main.rs",
          occurrences: [{ range: [0, 0, 0, 6], symbol, roles: 0 }],
        },
      ],
      [
        {
          path: "samples/main.rs",
          text,
          symbolIds: [],
          result: {
            symbols: [],
            links: [
              {
                kind: "calls",
                targetName: "helper",
                range: { start: 0, end: 6 },
              },
            ],
          },
        },
      ],
      {
        procMacroPackages: [],
        beside: (asked) =>
          asked === symbol ? { id: "own" } : { why: "not-declared" },
      },
    );
    return [
      joined.answers.get("samples/main.rs")?.get(0),
      joined.libraryAnswers.get("samples/main.rs")?.get(0)?.symbol,
    ];
  };
  assert.deepEqual(answer("0.1.0"), ["own", undefined]);
  // Published with the same version: our project file marks it.
  assert.deepEqual(answer("0.1.0+pymtheg.not-in-checkout"), [
    undefined,
    "util::helper",
  ]);
});
const haveAnalyzer = (process.env.PATH ?? "")
  .split(delimiter)
  .some((dir) => existsSync(join(dir, "rust-analyzer")));
test(
  "with rust-analyzer: a blanket impl is withheld and a concrete owner is offered",
  { skip: haveAnalyzer ? false : "rust-analyzer unavailable" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-owner-"));
    let store;
    try {
      const app = join(root, "app");
      for (const name of ["app", "dep"])
        await mkdir(join(root, name, "src"), { recursive: true });
      await writeFile(
        join(app, "Cargo.toml"),
        '[package]\nname="app"\nversion="0.1.0"\nedition="2021"\n[dependencies]\ndep={path="../dep"}\n',
      );
      await writeFile(
        join(root, "dep/Cargo.toml"),
        '[package]\nname="dep"\nversion="0.1.0"\nedition="2021"\n',
      );
      await writeFile(
        join(root, "dep/src/lib.rs"),
        "pub trait Go { fn go(&self); }\nimpl<Value> Go for Value { fn go(&self) {} }\npub struct X;\nimpl X { pub fn named(&self) {} }\npub struct Value;\npub trait Constructed { fn constructed(&self); }\npub struct Item<T>(pub T);\nimpl<T> Constructed for Item<T> { fn constructed(&self) {} }\npub trait Aliased { fn aliased(&self); }\npub type Identity<T> = T;\nimpl<T> Aliased for Identity<T> { fn aliased(&self) {} }\n",
      );
      await writeFile(
        join(app, "src/lib.rs"),
        `use dep::{Go, Constructed, Aliased};
pub fn call() { 42u32.go(); dep::X.named(); dep::Item(1u32).constructed(); 42u32.aliased(); }
fn pair() -> [u8; 2] { [1, 2] }
pub fn results(xs: &mut [u8]) {
    let _ = xs.is_ascii();
    let _ = xs.as_ptr().wrapping_add(1);
    let _ = xs.as_mut_ptr().wrapping_add(1);
    let _ = pair().map(u16::from);
    let _ = pair().into_iter().map(u16::from);
    let _ = std::path::PathBuf::from("a");
    let _: u64 = 1u32.into();
}
`,
      );
      store = openSqliteGraphStore(join(root, "graph.sqlite"), "owner");
      const report = await indexProject(
        app,
        languageRegistry([rust]),
        graphStore.graphStorage(store),
        {
          toolchainDirectory: join(root, "toolchain"),
          environment: process.env,
          toolchains: { rust: true },
          signal: new AbortController().signal,
        },
      );
      const state = toolchainState({ rust: true }, report.toolchains, () =>
        graphStore.toolchainLinkCounts(store, "rust"),
      ).rust;
      assert.equal(state.state, "used", JSON.stringify(state));
      const calls = graphStore
        .links(store)
        .filter((link) => link.kind === "calls" && link.file === "src/lib.rs");
      const blanket = calls.find((link) => link.targetName.endsWith(".go"));
      const concrete = calls.find((link) => link.targetName.endsWith(".named"));
      const array = calls.find((link) => link.targetName === "pair().map");
      assert.equal(array?.resolution, "library");
      assert.equal(array.libraries[0].symbol, "array::[T; N]::map");
      assert.equal(array.libraries[0].evidence, "toolchain-declaring-path");
      const iterator = calls.find(
        (link) => link.targetName === "pair().into_iter().map",
      );
      assert.equal(
        iterator?.libraries?.[0].symbol,
        "iter::traits::iterator::Iterator::map",
      );
      assert.equal(iterator.data.toolchainLibrary.dispatch, "trait-method");
      assert.equal(array.data.toolchainLibrary.dispatch, undefined);
      for (const [name, symbol] of [
        ["xs.is_ascii", "slice::ascii::[u8]::is_ascii"],
        ["xs.as_ptr().wrapping_add", "ptr::const_ptr::*const T::wrapping_add"],
        ["xs.as_mut_ptr().wrapping_add", "ptr::mut_ptr::*mut T::wrapping_add"],
        ["std::path::PathBuf::from", "<path::PathBuf as From>::from"],
        ["1u32.into", "convert::<T as Into<U>>::into"],
      ]) {
        const call = calls.find((link) => link.targetName === name);
        assert.equal(call?.resolution, "library");
        assert.equal(call.libraries[0].symbol, symbol);
        assert.equal(call.libraries[0].evidence, "toolchain-declaring-path");
      }
      assert.ok(blanket, "blanket call exists");
      assert.equal(blanket.data?.toolchainLibrary, undefined);
      assert.ok(
        !blanket.libraries?.some(
          (target) => target.evidence === "toolchain-declaring-path",
        ),
      );
      const aliased = calls.find((link) =>
        link.targetName.endsWith(".aliased"),
      );
      assert.ok(aliased, "aliased blanket call exists");
      assert.equal(aliased.data?.toolchainLibrary, undefined);
      const constructed = calls.find((link) =>
        link.targetName.endsWith(".constructed"),
      );
      assert.ok(constructed, "constructed owner call exists");
      assert.equal(
        constructed.data?.toolchainLibrary?.library?.symbol,
        "<Item as Constructed>::constructed",
      );
      assert.ok(concrete, "concrete call exists");
      assert.equal(
        concrete.data?.toolchainLibrary?.library?.symbol,
        "X::named",
      );
      assert.equal(concrete.data.toolchainLibrary.library.unit, "dep");
      assert.equal(concrete.resolution, "library");
      assert.ok(
        concrete.libraries.some(
          (target) =>
            target.symbol === "X::named" &&
            target.evidence === "toolchain-declaring-path",
        ),
      );
    } finally {
      if (store) graphStore.close(store);
      await rm(root, { recursive: true, force: true });
    }
  },
);
