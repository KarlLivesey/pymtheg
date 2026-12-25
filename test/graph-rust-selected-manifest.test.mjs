// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { standardMacroFacts } from "../dist/graph/languages/rust/std-macro-facts.js";
import { executeGraph } from "../dist/graph/commands.js";
import { openSqliteGraphStore } from "../dist/graph/store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { writeLocalTrust } from "../dist/project/local-trust.js";
import { storagePath } from "../dist/storage/local.js";
import * as graphStore from "../dist/graph/store.js";

const haveTools = ["rust-analyzer", "cargo"].every((tool) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .some((dir) => dir && existsSync(join(dir, tool))),
);

test(
  "trusted selected host binary reuses, invalidates and restores whole-checkout links",
  { skip: !haveTools },
  async (t) => {
    const work = await mkdtemp(join(tmpdir(), "pym-nested-rust-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    const savedCargoHome = process.env.CARGO_HOME;
    const cargoHome = join(work, "cargo-home");
    mkdirSync(cargoHome);
    process.env.CARGO_HOME = cargoHome;
    t.after(() => {
      if (savedCargoHome === undefined) delete process.env.CARGO_HOME;
      else process.env.CARGO_HOME = savedCargoHome;
    });
    const root = join(work, "checkout");
    const manifest = "app/Cargo.toml";
    const source = "app/src/main.rs";
    const cargo = (name) =>
      `[package]\nname = "${name}"\nedition = "2024"\nversion = "0.1.0"\n`;
    const code = `fn main() {
    for file in std::fs::read_dir(".").unwrap().filter_map(|e| e.ok()) {
        let _ = file.path().with_extension("bin");
    }
}\n`;
    const write = (file, text) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    write(manifest, cargo("app"));
    write(source, code);
    write("sibling/Cargo.toml", cargo("sibling"));
    write("sibling/src/main.rs", code);
    await initializeWorkspace(root);
    const select = (rustManifest, rust = true) =>
      write(
        ".pymtheg/settings.json",
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { trust: "trusted", rustManifest, toolchain: { rust } },
        }),
      );
    const index = (options) =>
      executeGraph({ command: "index", root }, options);
    const file = (noSync = false) =>
      executeGraph({ command: "file", root, args: [source], noSync });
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

    // The toolchain's standard macro facts are asked once per process; the
    // launches counted below are the index's own.
    await standardMacroFacts({ root, trusted: true });
    const spawning = channel("child_process");
    let launches = 0;
    const onSpawn = () => launches++;
    spawning.subscribe(onSpawn);
    t.after(() => spawning.unsubscribe(onSpawn));
    select(manifest);
    const noTrust = await index();
    assert.equal(noTrust.trust, "unanswered");
    assert.equal(noTrust.toolchain, undefined);
    assert.equal(launches, 0);
    const bare = rows();

    await writeLocalTrust(root, "trusted");
    const cold = await index();
    if (
      cold.toolchain?.rust?.state === "unavailable" &&
      /rust-src|--version/.test(cold.toolchain.rust.reason)
    ) {
      t.skip(cold.toolchain.rust.reason.replace(/^.*rust-src/, "rust-src"));
      return;
    }
    assert.equal(
      cold.toolchain.rust.state,
      "used",
      JSON.stringify(cold.toolchain.rust),
    );
    assert.match(
      cold.toolchain.rust.configuration,
      /manifest app\/Cargo\.toml, bin app$/,
    );
    assert.equal(cold.toolchain.rust.cached, false);
    const decided = rows();
    const call = decided.find(
      (l) => l.file === source && l.targetName.endsWith("with_extension"),
    );
    assert.equal(call?.libraries?.[0]?.symbol, "path::Path::with_extension");
    assert.deepEqual(
      call.data.toolchainLibrary.routeOff,
      bare.find((l) => l.id === call.id).data,
    );
    assert.deepEqual(
      decided.filter((l) => l.file.startsWith("sibling/")),
      bare.filter((l) => l.file.startsWith("sibling/")),
    );
    assert.equal(existsSync(join(root, "app", "Cargo.lock")), false);
    assert.equal(existsSync(join(root, "app", "target")), false);

    launches = 0;
    assert.equal((await file()).sync.mode, "unchanged");
    assert.equal((await index()).toolchain.rust.cached, true);
    assert.equal(launches, 0);
    assert.deepEqual(rows(), decided);

    // A changed input makes the route stale, with source-only rows; the
    // same input again is the cached index (a changed input re-running
    // rust-analyzer is the fake toolchain's case, graph-rust-toolchain-runs).
    write(manifest, cargo("app") + "# changed input\n");
    assert.equal((await file(true)).data, null);
    assert.equal((await file()).toolchain.rust.state, "stale");
    assert.equal(launches, 0);
    assert.deepEqual(rows(), bare);
    write(manifest, cargo("app"));
    assert.equal((await index()).toolchain.rust.cached, true);
    assert.deepEqual(rows(), decided);

    const config = join(cargoHome, "config.toml");
    const included = join(work, "target.toml");
    writeFileSync(included, "[build]\n");
    writeFileSync(config, `include = [${JSON.stringify(included)}]\n`);
    launches = 0;
    // An external-only change bypasses the captured file inventory. The
    // read-only preflight must publish source-only rows before any refresh.
    assert.equal((await file()).toolchain.rust.state, "stale");
    assert.equal(launches, 0);
    assert.deepEqual(rows(), bare);
    const assertRefused = (answer) => {
      assert.equal(answer.toolchain.rust.state, "unavailable");
      assert.match(
        answer.toolchain.rust.reason,
        /Cargo config includes are unsupported/,
      );
      assert.equal(launches, 0);
      assert.deepEqual(rows(), bare);
    };
    assertRefused(await index());
    writeFileSync(included, '[build]\ntarget = "wasm32-unknown-unknown"\n');
    assertRefused(await file());
    await rm(config);
    assert.equal((await index()).toolchain.rust.cached, true);
    assert.deepEqual(rows(), decided);

    select(manifest, false);
    assert.equal((await file(true)).data, null);
    assert.equal((await file()).toolchain, undefined);
    assert.deepEqual(rows(), bare);

    select(manifest);
    // One run (no retry): the run whose selection changed under it is
    // refused and writes nothing.
    await assert.rejects(
      index({
        retryTakeOver: false,
        progress(event) {
          if (
            event.phase === "analyze" &&
            event.module === "rust" &&
            event.done === 0
          )
            select("sibling/Cargo.toml");
        },
      }),
      { code: "concurrent-update" },
    );
    assert.deepEqual(rows(), bare);

    symlinkSync("app", join(root, "alias"));
    for (const invalid of [
      "../app/Cargo.toml",
      "missing/Cargo.toml",
      "alias/Cargo.toml",
    ]) {
      select(invalid);
      launches = 0;
      const rejected = await index();
      assert.match(
        rejected.toolchain.rust.reason,
        /checkout-relative|confined captured/,
      );
      assert.equal(rejected.toolchain.rust.state, "unavailable");
      assert.equal(launches, 0);
      assert.deepEqual(rows(), bare);
    }

    select(manifest);
    write(
      "app/.cargo/config.toml",
      '[build]\ntarget = "wasm32-unknown-unknown"\n',
    );
    assert.match(
      (await index()).toolchain.rust.reason,
      /requires the host target/,
    );
    await rm(join(root, "app/.cargo/config.toml"));
    write("sibling/src/lib.rs", "pub fn help() {}\n");
    write(
      manifest,
      cargo("app") + '[dependencies]\nsibling = { path = "../sibling" }\n',
    );
    assert.match(
      (await index()).toolchain.rust.reason,
      /dependency-free binary/,
    );
    assert.equal(
      rows().some((l) => l.data?.toolchain || l.data?.toolchainLibrary),
      false,
    );

    write(manifest, cargo("app"));
    const outside = join(work, "outside.rs");
    writeFileSync(outside, "pub fn help() {}\n");
    write(
      source,
      `#[path = ${JSON.stringify(outside)}]\nmod external;\nfn main() { external::help(); }\n`,
    );
    assert.match(
      (await index()).toolchain.rust.reason,
      /unverified compiler source inputs/,
    );
  },
);
