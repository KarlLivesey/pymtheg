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
});

test("verified standard impl bodies answer exact call tokens; blankets and trait declarations do not", () => {
  const into = symbol("core", "convert/impl#[T][`Into<U>`]into().");
  const toString = symbol("alloc", "string/impl#[T][ToString]to_string().");
  const clone = symbol("alloc", "string/impl#[String][Clone]clone().");
  const trait = symbol("core", "iter/traits/iterator/Iterator#map().");
  const dependency =
    "rust-analyzer cargo foreign 1.0.0 convert/impl#[T][`Into<U>`]into().";
  const calls = [
    ["into", into],
    ["to_string", toString],
    ["clone", clone],
    ["map", trait],
    ["into", dependency],
  ];
  const text = calls.map(([name]) => `x.${name}()`).join("\n");
  const documents = [
    {
      path: "src/lib.rs",
      occurrences: calls.map(([name, symbol], line) => ({
        range: [line, 2, line, 2 + name.length],
        symbol,
        roles: 0,
      })),
    },
  ];
  let start = 0;
  const links = calls.map(([name]) => {
    const end = start + 2 + name.length;
    const link = {
      kind: "calls",
      targetName: `x.${name}`,
      range: { start, end },
    };
    start = end + 3;
    return link;
  });
  const files = [
    { path: "src/lib.rs", text, symbolIds: [], result: { symbols: [], links } },
  ];
  assert.equal(
    joinScip(documents, files, { procMacroPackages: [] }).libraryAnswers.size,
    0,
  );
  const joined = joinScip(
    documents,
    files,
    {
      procMacroPackages: [],
      standardImpls: new Map([
        [into, "convert::<T as Into<U>>::into"],
        [toString, "string::<T as ToString>::to_string"],
        [clone, "<string::String as Clone>::clone"],
        [trait, "unused"],
      ]),
    },
    true,
  );
  assert.deepEqual(
    [...joined.libraryAnswers.get("src/lib.rs")].map(([index, answer]) => [
      index,
      answer.unit,
      answer.symbol,
    ]),
    [
      [0, "core", "convert::<T as Into<U>>::into"],
      [1, "alloc", "string::<T as ToString>::to_string"],
      [2, "alloc", "<string::String as Clone>::clone"],
    ],
  );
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
      assert.equal(iterator?.resolution, "unresolved");
      for (const [name, symbol] of [
        ["xs.is_ascii", "slice::ascii::[u8]::is_ascii"],
        ["xs.as_ptr().wrapping_add", "ptr::const_ptr::*const T::wrapping_add"],
        ["xs.as_mut_ptr().wrapping_add", "ptr::mut_ptr::*mut T::wrapping_add"],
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
