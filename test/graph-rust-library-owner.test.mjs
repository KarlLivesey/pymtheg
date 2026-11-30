// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import {
  LanguageRegistry,
  SqliteGraphStore,
  indexProject,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import { parseSymbol } from "../dist/graph/languages/rust/scip.js";
import { libraryPath } from "../dist/graph/languages/rust/toolchain-join.js";
import { toolchainState } from "../dist/graph/command-toolchain.js";

const path = (descriptor) =>
  libraryPath(parseSymbol(`rust-analyzer cargo dep 0.1.0 ${descriptor}`));

test("D24 owner proof uses impl structure, never identifier spelling", () => {
  for (const name of ["T", "X", "Value", "Thing", "u32"]) {
    assert.equal(path(`impl#[${name}][Go]go().`), undefined, name);
    assert.equal(path(`impl#[${name}]named().`), `${name}::named`, name);
  }
  assert.equal(
    path("inner/impl#[`Item<Value>`][Go]go()."),
    "<inner::Item as Go>::go",
  );
  // An associated type can still depend on a generic parameter.
  assert.equal(path("impl#[`Value::Item`][Go]go()."), undefined);
  assert.equal(path("impl#[`&Value`][Go]go()."), undefined);
});

const haveAnalyzer = (process.env.PATH ?? "")
  .split(delimiter)
  .some((dir) => existsSync(join(dir, "rust-analyzer")));
test(
  "real rust-analyzer D24: external blanket Value is withheld and concrete X is offered",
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
        "use dep::{Go, Constructed, Aliased};\npub fn call() { 42u32.go(); dep::X.named(); dep::Item(1u32).constructed(); 42u32.aliased(); }\n",
      );
      store = new SqliteGraphStore(join(root, "graph.sqlite"), "owner");
      const report = await indexProject(
        app,
        new LanguageRegistry([rust]),
        store,
        {
          toolchainDirectory: join(root, "toolchain"),
          environment: process.env,
          toolchains: { rust: true },
          signal: new AbortController().signal,
        },
      );
      const state = toolchainState(
        { rust: true },
        report.toolchains,
        store.toolchainLinkCounts("rust"),
      ).rust;
      assert.equal(state.state, "used", JSON.stringify(state));
      const calls = store
        .links()
        .filter((link) => link.kind === "calls" && link.file === "src/lib.rs");
      const blanket = calls.find((link) => link.targetName.endsWith(".go"));
      const concrete = calls.find((link) => link.targetName.endsWith(".named"));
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
      store?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
