// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  inputsFingerprint,
  installation,
  resolvedKey,
  runAnalyzer,
} from "../dist/graph/languages/rust/toolchain.js";

async function scratch(use) {
  const dir = await mkdtemp(join(tmpdir(), "pym-rust-integrity-"));
  try {
    await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function tools(dir) {
  mkdirSync(dir, { recursive: true });
  const marker = join(dir, "spawned");
  const sysroot = join(dir, "sysroot");
  mkdirSync(join(sysroot, "lib/rustlib/src/rust/library"), { recursive: true });
  for (const name of ["rust-analyzer", "cargo", "rustc"]) {
    const file = join(dir, name);
    writeFileSync(
      file,
      `#!${process.execPath}\nconst fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(name + "\n")});
console.log(process.argv[2] === '--print' ? ${JSON.stringify(sysroot)} :
${JSON.stringify(name === "rustc" ? "host: fake-host\nrelease: 1.0" : name + " 1.0")});\n`,
    );
    chmodSync(file, 0o755);
  }
  return { PATH: dir, HOME: dir };
}

for (const mode of [
  "direct",
  "directory-symlink",
  "file-symlink",
  "explicit",
]) {
  test(`trust: reject ${mode} analyzer in checkout before any spawn`, async () => {
    await scratch(async (dir) => {
      const root = join(dir, "project");
      const bin = join(root, "bin");
      const env = tools(bin);
      if (mode === "directory-symlink") {
        symlinkSync(bin, join(dir, "alias"));
        env.PATH = join(dir, "alias");
      } else if (mode === "file-symlink") {
        const outside = join(dir, "outside");
        tools(outside);
        await rm(join(outside, "rust-analyzer"));
        symlinkSync(join(bin, "rust-analyzer"), join(outside, "rust-analyzer"));
        env.PATH = outside;
      }
      const result = await installation(
        mode === "explicit" ? join(bin, "rust-analyzer") : true,
        env,
        join(dir, "work"),
        root,
      );
      assert.match(result.unavailable, /inside the checkout/);
      assert.equal(existsSync(join(bin, "spawned")), false);
      assert.equal(existsSync(join(dir, "outside", "spawned")), false);
    });
  });
}

test("trust: preserve external PATH tools and their invocation spelling", async () => {
  await scratch(async (dir) => {
    const root = join(dir, "project");
    mkdirSync(root);
    const env = tools(join(dir, "tools"));
    const alias = join(dir, "alias");
    symlinkSync(env.PATH, alias);
    const result = await installation(
      true,
      { ...env, PATH: alias },
      join(dir, "work"),
      root,
    );
    assert.equal(result.analyzer, join(alias, "rust-analyzer"));
    assert.equal(result.unavailable, undefined);
    assert.equal(
      readFileSync(join(env.PATH, "spawned"), "utf8")
        .split("\n")
        .filter(Boolean).length,
      4,
    );
  });
});

test("trust: trusted default indexing and warm queries never spawn checkout PATH tools", async () => {
  await scratch(async (dir) => {
    const root = join(dir, "project");
    const env = tools(join(root, "bin"));
    writeFileSync(
      join(root, "Cargo.toml"),
      '[package]\nname = "sample"\nversion = "0.1.0"\n',
    );
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/lib.rs"), "pub fn sample() {}\n");
    const { initializeWorkspace } = await import(
      "../dist/project/workspace.js"
    );
    const { executeGraph } = await import("../dist/graph/commands.js");
    await initializeWorkspace(root, undefined, { trust: "trusted" });
    const previous = process.env.PATH;
    process.env.PATH = env.PATH;
    try {
      for (const command of ["index", "search", "search"]) {
        const answer = await executeGraph({
          command,
          root,
          args: command === "search" ? ["sample"] : [],
        });
        assert.equal(answer.toolchain.rust.state, "unavailable");
        assert.match(answer.toolchain.rust.reason, /inside the checkout/);
        assert.equal(existsSync(join(env.PATH, "spawned")), false);
      }
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
    }
  });
});

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("cache: index and report reads reject torn, legacy and competing pairs, including input reverts", async () => {
  await scratch(async (dir) => {
    const key = "a".repeat(64);
    const input = join(dir, "input");
    const putInput = (text) => {
      writeFileSync(input, text);
      utimesSync(input, 1000, 1000);
    };
    putInput("A");
    const inputs = { folders: [], files: [input] };
    const bytesA = Buffer.from([18, 3, 10, 1, 97]);
    const bytesB = Buffer.from([18, 3, 10, 1, 98]);
    const record = (bytes, target) => ({
      partial: [],
      facts: { libraryRoots: [target] },
      target,
      inputs,
      inputsFingerprint: inputsFingerprint(inputs),
      scipHash: digest(bytes),
    });
    const a = record(bytesA, "A");
    putInput("B");
    const b = record(bytesB, "B");
    putInput("A");
    for (const noDefaultFeatures of [false, true]) {
      const controls = { noDefaultFeatures };
      const stem = join(
        dir,
        `scip-${key.slice(0, 32)}${noDefaultFeatures ? "-nodefault" : ""}`,
      );
      // A pre-aborted fresh run must throw. Only a valid cache can return.
      const read = () =>
        runAnalyzer(
          dir,
          { base: {} },
          [],
          [],
          dir,
          {},
          key,
          AbortSignal.abort(),
          controls,
        );
      const miss = async () => {
        assert.equal(resolvedKey(dir, key, controls), key);
        await assert.rejects(read(), { name: "AbortError" });
      };
      const publish = (metadata, bytes) => {
        writeFileSync(`${stem}.json`, JSON.stringify(metadata));
        writeFileSync(`${stem}.scip`, bytes);
      };
      publish(a, bytesA);
      const aKey = resolvedKey(dir, key, controls);
      assert.notEqual(aKey, key);
      assert.equal((await read()).target, "A");
      // Writer B dies after replacing bytes; A's inputs then revert.
      writeFileSync(`${stem}.scip`, bytesB);
      await miss();
      // Writer B's metadata wins after A's bytes; the inverse interleave.
      publish(b, bytesA);
      await miss();
      // A completed B pair stays stale while its inputs are A.
      publish(b, bytesB);
      assert.equal(resolvedKey(dir, key, controls), aKey);
      await assert.rejects(read(), { name: "AbortError" });
      putInput("B");
      const accepted = await read();
      assert.equal(accepted.target, "B");
      assert.deepEqual(accepted.scip, bytesB);
      assert.equal(accepted.key, resolvedKey(dir, key, controls));
      putInput("A");
      publish(a, bytesA);
      assert.equal((await read()).target, "A");
      const { scipHash: omitted, ...legacy } = a;
      publish(legacy, bytesA);
      await miss();
      publish(a, bytesA);
      await rm(`${stem}.scip`);
      await miss();
      assert.equal(
        existsSync(`${stem}.json`),
        true,
        "readers never unlink another writer's metadata",
      );
    }
  });
});
