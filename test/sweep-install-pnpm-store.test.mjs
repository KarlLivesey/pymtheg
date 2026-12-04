// SPDX-License-Identifier: MIT
// C-113: one installation must not change the installed files of another
// checkout that the sweep is indexing. pnpm before 12 copies packages out of
// the sweep's shared content store; pnpm 12 (the native 12.0.0 CLI and the
// Corepack route) gets a content store of its own for each checkout. Every
// other installer argument is as before.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installation } from "../scripts/sweep/install.mjs";

const json = (value) => JSON.stringify(value, null, 2) + "\n";

async function fixture(t) {
  const scratch = await mkdtemp(join(tmpdir(), "sweep-pnpm-store-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const checkout = async (name, manifest, lock) => {
    const root = join(scratch, "work", name, "checkout");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "package.json"), json(manifest));
    if (lock) await writeFile(join(root, "pnpm-lock.yaml"), lock);
    return root;
  };
  return { scratch, cache: join(scratch, "install-cache"), checkout };
}

const lock9 = "lockfileVersion: '9.0'\n";
const lock6 = "lockfileVersion: '6.0'\n";
const base = [
  "install",
  "--frozen-lockfile",
  "--ignore-scripts",
  "--ignore-pnpmfile",
];
const storeOf = (setup) => {
  const at = setup.args.indexOf("--store-dir");
  assert.ok(
    at >= 0 && at === setup.args.length - 2,
    "the store is the last argument",
  );
  return setup.args[at + 1];
};

for (const [route, declared, expected] of [
  [
    "native 12.0.0",
    "pnpm@12.0.0",
    { version: "12.0.0", native: true, prefix: [] },
  ],
  [
    "Corepack 12.25.1",
    "pnpm@12.25.1",
    { version: "12.25.1", native: false, prefix: ["pnpm@12.25.1"] },
  ],
]) {
  test(`pnpm 12 (${route}) gives each checkout its own store`, async (t) => {
    const { scratch, cache, checkout } = await fixture(t);
    const one = await checkout("one", { packageManager: declared }, lock9);
    const two = await checkout("two", { packageManager: declared }, lock9);
    const first = await installation(one, scratch);
    const second = await installation(two, scratch);
    for (const setup of [first, second]) {
      assert.equal(setup.manager, "pnpm");
      assert.equal(setup.command, "corepack");
      assert.equal(setup.version, expected.version);
      assert.equal(Boolean(setup.native), expected.native);
      assert.deepEqual(setup.prefix, expected.prefix);
      // Both pnpm 12 routes use separate stores without the legacy arguments.
      assert.deepEqual(setup.args.slice(0, -2), base);
      assert.ok(
        !setup.args.some((arg) => arg.includes("package-import-method")),
      );
      const store = storeOf(setup);
      assert.ok(store.startsWith(join(cache, "pnpm-checkout-stores") + "/"));
      assert.notEqual(store, join(cache, "pnpm"));
      assert.equal(setup.env.npm_config_production, "false");
      assert.equal(setup.env.npm_config_ignore_scripts, "true");
    }
    assert.notEqual(storeOf(first), storeOf(second));
    // A repeated install into the same checkout, under any spelling of its
    // path, reuses that checkout's store.
    assert.equal(storeOf(await installation(one, scratch)), storeOf(first));
    const alias = join(scratch, "alias");
    await symlink(one, alias);
    assert.equal(storeOf(await installation(alias, scratch)), storeOf(first));
    // A configured independent root inside the checkout is another
    // installation with another store.
    const nested = join(one, "docs");
    await mkdir(nested);
    await writeFile(
      join(nested, "package.json"),
      json({ packageManager: declared }),
    );
    await writeFile(join(nested, "pnpm-lock.yaml"), lock9);
    const inner = storeOf(await installation(nested, scratch));
    assert.ok(![storeOf(first), storeOf(second)].includes(inner));
  });
}

for (const [route, manifest, lock, version, prefix] of [
  ["default for lockfile 9", {}, lock9, "10.15.1", ["pnpm@10.15.1"]],
  ["default for lockfile 6", {}, lock6, "8.15.9", ["pnpm@8.15.9"]],
  [
    "declared 11.20.0",
    { packageManager: "pnpm@11.20.0" },
    lock9,
    "11.20.0",
    ["pnpm@11.20.0"],
  ],
  [
    "declared 9.6.0 with a hash",
    { packageManager: "pnpm@9.6.0+sha256.abc123" },
    lock9,
    "9.6.0",
    ["pnpm@9.6.0+sha256.abc123"],
  ],
]) {
  test(`pnpm before 12 (${route}) copies from the shared store`, async (t) => {
    const { scratch, cache, checkout } = await fixture(t);
    const one = await installation(
      await checkout("one", manifest, lock),
      scratch,
    );
    const two = await installation(
      await checkout("two", manifest, lock),
      scratch,
    );
    for (const setup of [one, two]) {
      assert.equal(setup.version, version);
      assert.equal(setup.native, undefined);
      assert.deepEqual(setup.prefix, prefix);
      assert.deepEqual(setup.args, [
        ...base,
        "--config.manage-package-manager-versions=false",
        "--virtual-store-dir=node_modules/.pnpm",
        `--config.cache-dir=${join(cache, "pnpm-meta")}`,
        "--package-import-method=copy",
        "--store-dir",
        join(cache, "pnpm"),
      ]);
    }
  });
}

test("the other package managers keep their arguments and lockfile checks", async (t) => {
  const { scratch, cache, checkout } = await fixture(t);
  const write = (root, name, text) => writeFile(join(root, name), text);
  const npm = await checkout("npm", { name: "app" });
  await write(npm, "package-lock.json", json({ lockfileVersion: 3 }));
  assert.deepEqual((await installation(npm, scratch)).args, [
    "ci",
    "--include=dev",
    "--ignore-scripts",
    "--script-shell=/bin/false",
    "--no-audit",
    "--no-fund",
  ]);
  const classic = await checkout("classic", { name: "app" });
  await write(classic, "yarn.lock", "# yarn lockfile v1\n");
  assert.deepEqual((await installation(classic, scratch)).args, [
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
    "--non-interactive",
    "--production=false",
    "--cache-folder",
    join(cache, "yarn-classic"),
  ]);
  const berry = await checkout("berry", { name: "app" });
  await write(berry, "yarn.lock", "__metadata:\n  version: 8\n");
  assert.deepEqual((await installation(berry, scratch)).args, [
    "install",
    "--immutable",
    "--mode=skip-build",
  ]);
  if (process.platform === "linux" && process.arch === "x64") {
    const bun = await checkout("bun", { name: "app" });
    await write(bun, "bun.lock", "{}\n");
    assert.deepEqual((await installation(bun, scratch)).args, [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--cache-dir",
      join(cache, "bun"),
    ]);
    const nub = await checkout("nub", { packageManager: "nub@0.8.3" }, lock9);
    assert.deepEqual((await installation(nub, scratch)).args, [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
    ]);
  }
  // Refusals are unchanged on both pnpm routes.
  const git =
    "resolution: {tarball: git+https://example.invalid/project.git}\n";
  for (const declared of ["pnpm@12.0.0", "pnpm@11.20.0"]) {
    const root = await checkout(
      `git-${declared}`,
      { packageManager: declared },
      git,
    );
    assert.deepEqual(await installation(root, scratch), {
      manager: "pnpm",
      status: "unsupported",
      reason: "git-dependency",
    });
    const missing = await checkout(`missing-${declared}`, {
      packageManager: declared,
    });
    assert.deepEqual(await installation(missing, scratch), {
      status: "unsupported",
      reason: "missing-lockfile",
    });
  }
});
