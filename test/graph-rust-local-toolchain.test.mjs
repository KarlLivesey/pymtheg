// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { openSqliteGraphStore } from "../dist/graph/store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { storagePath } from "../dist/storage/local.js";
import * as graphStore from "../dist/graph/store.js";

const haveTools = ["cargo", "rust-analyzer"].every((tool) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .some((dir) => dir && existsSync(join(dir, tool))),
);

test(
  "real Rust locals keep precise anchors across warm, edit and route-off",
  { skip: !haveTools },
  async (t) => {
    const work = await mkdtemp(join(tmpdir(), "pym-local-route-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    const root = join(work, "crate");
    const write = (file, text) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const pkg = (name) =>
      `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n`;
    write(
      "Cargo.toml",
      pkg("binding-sites") +
        '[dependencies]\nidentity-macro = { path = "identity-macro" }\n',
    );
    write(
      "identity-macro/Cargo.toml",
      pkg("identity-macro") + "[lib]\nproc-macro = true\n",
    );
    write(
      "identity-macro/src/lib.rs",
      `use proc_macro::TokenStream;
#[proc_macro_attribute]
pub fn opaque(_: TokenStream, item: TokenStream) -> TokenStream { item }
#[proc_macro_attribute]
pub fn emptied(_: TokenStream, item: TokenStream) -> TokenStream {
    let mut kept: Vec<_> = item.into_iter().collect();
    kept.pop();
    kept.into_iter().chain("{}".parse::<TokenStream>().unwrap()).collect()
}
#[proc_macro_attribute]
pub fn copied(_: TokenStream, item: TokenStream) -> TokenStream {
    let within = |name: &str, first: &str| {
        let body = first.parse::<TokenStream>().unwrap().into_iter().chain(item.clone());
        let body = proc_macro::Group::new(proc_macro::Delimiter::Brace, body.collect());
        format!("mod {name}").parse::<TokenStream>().unwrap().into_iter()
            .chain([proc_macro::TokenTree::Group(body)])
    };
    within("one", "use super::helper;").chain(within("two", "use super::other as helper;")).collect()
}
#[proc_macro_attribute]
pub fn reparsed(_: TokenStream, item: TokenStream) -> TokenStream {
    item.to_string().parse().unwrap()
}
`,
    );
    const file = "src/lib.rs";
    const source = `use std::{fmt as saved, io::*};
pub fn visible<T, const N: usize>(item: T) -> T {
    let saved = item;
    { let saved = N; let _ = saved; }
    saved
}

#[identity_macro::opaque]
pub fn hidden(value: u32) -> u32 { value }
pub fn helper() {}
pub fn other() {}
#[identity_macro::opaque]
#[identity_macro::opaque]
pub fn kept() { helper(); /* a kept call */ }
#[identity_macro::emptied]
pub fn emptied() { helper(); }
#[identity_macro::opaque]
#[identity_macro::emptied]
pub fn emptied_later() { helper(); }
#[identity_macro::copied]
pub fn copied() { helper(); }
#[identity_macro::reparsed]
pub fn reparsed() { helper(); }
`;
    write(file, source);
    await initializeWorkspace(root, undefined, { trust: "trusted" });
    const settings = (rust) =>
      write(
        ".pymtheg/settings.json",
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { toolchain: { rust } },
        }),
      );
    const index = () => executeGraph({ command: "index", root });
    const query = (noSync = false) =>
      executeGraph({ command: "file", root, args: [file], noSync });
    const rows = () => {
      const store = openSqliteGraphStore(storagePath(root, "graph"));
      try {
        return graphStore
          .moduleLinks(store, "rust")
          .sort((a, b) => a.id.localeCompare(b.id));
      } finally {
        graphStore.close(store);
      }
    };
    settings(false);
    assert.equal((await index()).sync.complete, true);
    const bare = rows();
    settings(true);
    const cold = await index();
    if (
      cold.toolchain?.rust?.state === "unavailable" &&
      /rust-src|--version/.test(cold.toolchain.rust.reason)
    ) {
      t.skip("pinned Rust analyzer components unavailable");
      return;
    }
    assert.equal(
      cold.toolchain.rust.state,
      "used",
      JSON.stringify(cold.toolchain.rust),
    );
    const used = rows();
    const shadows = used.filter(
      (l) => l.file === file && l.targetName === "saved" && l.kind === "values",
    );
    assert.equal(shadows.length, 2);
    assert.ok(
      shadows.every(
        (l) =>
          l.resolution === "resolved" &&
          l.data.toolchain?.origin === "toolchain",
      ),
    );
    assert.equal(shadows[0].targetId, shadows[1].targetId);
    assert.notEqual(
      shadows[0].data.localBinding.start,
      shadows[1].data.localBinding.start,
    );
    assert.ok(shadows.some((l) => l.data.toolchain.from === "unresolved"));
    for (const l of shadows) {
      const sourceOnly = bare.find((b) => b.id === l.id);
      assert.deepEqual(l.data.localBinding, sourceOnly.data.localBinding);
      if (l.data.toolchain.routeOff)
        assert.deepEqual(l.data.toolchain.routeOff, sourceOnly.data);
    }
    const opaque = used.find(
      (l) => l.file === file && l.targetName === "value" && l.kind === "values",
    );
    // An attribute macro that gives a written name back once keeps its
    // answer; one that drops, copies or rebuilds the name does not.
    assert.equal(opaque.data.toolchain?.origin, "toolchain");
    const calls = used.filter(
      (l) => l.file === file && l.targetName === "helper" && l.kind === "calls",
    );
    assert.deepEqual(
      calls
        .sort((a, b) => a.range.start - b.range.start)
        .map((l) => l.data.toolchainOutcome ?? l.data.toolchain?.origin),
      ["toolchain", ...Array(4).fill("withheld:opaque-expansion")],
    );
    const launches = [];
    const spawning = channel("child_process");
    const onSpawn = (e) => launches.push(e);
    spawning.subscribe(onSpawn);
    t.after(() => spawning.unsubscribe(onSpawn));
    assert.equal((await index()).toolchain.rust.cached, true);
    assert.deepEqual(rows(), used);
    assert.equal(launches.length, 0);
    const edit = "// changed offsets\n";
    write(file, edit + source);
    assert.equal((await query(true)).data, null);
    assert.equal((await query()).toolchain.rust.state, "stale");
    assert.equal(launches.length, 0);
    assert.equal(
      rows().some((l) => l.data?.toolchain),
      false,
    );
    assert.equal((await index()).toolchain.rust.state, "used");
    const current = rows();
    for (const old of shadows) {
      const updated = current.find((l) => l.id === old.id);
      assert.equal(updated.data.toolchain.origin, "toolchain");
      assert.equal(
        updated.data.localBinding.start,
        old.data.localBinding.start + edit.length,
      );
      assert.equal(
        updated.data.localBinding.end,
        old.data.localBinding.end + edit.length,
      );
    }
    write(file, source);
    settings(false);
    assert.equal((await query()).toolchain, undefined);
    assert.deepEqual(rows(), bare);
  },
);
