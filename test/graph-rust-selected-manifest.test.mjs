// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { SqliteGraphStore } from "../dist/graph/store.js";
import { prepareRun } from "../dist/graph/languages/rust/toolchain.js";
import {
  joinScip,
  selectedDocument,
} from "../dist/graph/languages/rust/toolchain-join.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { writeLocalTrust } from "../dist/project/local-trust.js";
import { storagePath } from "../dist/storage/local.js";

test("selected SCIP roots need unique documents and Cargo owners", () => {
  const target = {
    document: "src/main.rs",
    source: "app/src/main.rs",
    package: "app",
    version: "0.1.0",
    name: "app",
  };
  const occurrence = (symbol, range, roles = 0) => ({
    symbol: `rust-analyzer cargo ${symbol}`,
    range,
    roles,
  });
  const root = {
    path: target.document,
    occurrences: [
      occurrence("app 0.1.0 main().", [0, 3, 0, 7], 1),
      occurrence("sibling 0.1.0 help().", [0, 12, 0, 16]),
    ],
  };
  const rebased = selectedDocument(
    [root, { ...root, path: "src/other.rs" }],
    target,
  );
  assert.equal(rebased.path, target.source);
  assert.equal(
    selectedDocument([root, { ...root, path: "./src/main.rs" }], target),
    undefined,
  );
  assert.equal(
    selectedDocument([{ ...root, path: "../src/main.rs" }], target),
    undefined,
  );
  assert.equal(
    selectedDocument(
      [
        {
          ...root,
          occurrences: [occurrence("sibling 0.1.0 main().", [0, 3, 0, 7], 1)],
        },
      ],
      target,
    ),
    undefined,
  );
  const joined = joinScip(
    [rebased],
    [
      {
        path: target.source,
        text: "fn main() { help(); }",
        result: {
          symbols: [],
          links: [
            {
              kind: "calls",
              targetName: "help",
              range: { start: 12, end: 16 },
            },
          ],
        },
        symbolIds: [],
      },
    ],
    { selected: target, procMacroPackages: [] },
  );
  assert.equal(joined.counts["none:unproven-package"], 1);
  assert.equal(joined.libraryAnswers.size, 0);
});

test("selected manifests reject includes throughout Cargo's direct config search", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "pym-rust-config-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const root = join(work, "checkout");
  const cargoHome = join(work, "cargo-home");
  const workDir = join(work, "cache", "rust");
  mkdirSync(workDir, { recursive: true });
  const prepare = (manifest) =>
    prepareRun(root, { cargoHome }, [], workDir, manifest);
  const manifest = "packages/app/Cargo.toml";
  const target = join(work, "target.toml");
  writeFileSync(target, "[build]\n");
  const include = JSON.stringify(target);
  for (const [path, text] of [
    [
      join(root, "packages/app/.cargo/config.toml"),
      String.raw`"\u0069nclude" = [${include}]`,
    ],
    [join(root, "packages/.cargo/config"), `'include' = [${include}]`],
    [join(root, ".cargo/config.toml"), `include = [${include}]`],
    [join(work, "cache/.cargo/config.toml"), `include = [${include}]`],
    [join(cargoHome, "config"), `include = [${include}]`],
  ]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    assert.match(
      prepare(manifest).unavailable,
      /Cargo config includes are unsupported/,
    );
    assert.equal(prepare().unavailable, undefined);
    await rm(path);
  }
  const checked = join(cargoHome, "config.toml");
  writeFileSync(checked, '[env]\ninclude = "ordinary environment value"\n');
  assert.equal(prepare(manifest).manifest, manifest);
  writeFileSync(checked, "timestamp = 1979-05-27T07:32:00Z\n");
  assert.match(prepare(manifest).unavailable, /supported TOML/);
  await rm(checked);
  symlinkSync(target, checked);
  assert.match(prepare(manifest).unavailable, /regular Cargo config files/);
});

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
      const store = new SqliteGraphStore(storagePath(root, "graph"));
      try {
        return store
          .moduleLinks("rust")
          .sort((a, b) => a.id.localeCompare(b.id));
      } finally {
        store.close();
      }
    };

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

    write(manifest, cargo("app") + "# changed input\n");
    assert.equal((await file(true)).data, null);
    assert.equal((await file()).toolchain.rust.state, "stale");
    assert.equal(launches, 0);
    assert.deepEqual(rows(), bare);
    assert.equal((await index()).toolchain.rust.cached, false);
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
    await assert.rejects(
      index({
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
