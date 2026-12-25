// SPDX-License-Identifier: MIT
// The installed sweep's install policy: which pins get a configured npm
// root, which roots are refused, and which content store each pnpm
// installation uses.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { installation } from "../scripts/sweep/install.mjs";
import {
  checkedInstallRoots,
  effectiveInstallRoot,
  installRootFor,
  installRootProblem,
} from "../scripts/sweep/run.mjs";

const commit = "a".repeat(40);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof text === "string" ? text : json(text),
    );
  }
};
const emptyLock = (name) => ({
  name,
  lockfileVersion: 3,
  requires: true,
  packages: { "": { name } },
});

test("install-root pins name one exact commit and one confined relative root", () => {
  const pin = { id: "Owner/Repo", commit, root: "core" };
  const selected = checkedInstallRoots({ schema: 1, pins: [pin] });
  const row = { id: "owner/repo", commit };
  assert.equal(installRootFor(selected, row), "core");
  assert.equal(
    installRootFor(selected, { ...row, commit: "b".repeat(40) }),
    undefined,
  );
  // A manifest row's own field is never a policy.
  assert.equal(
    effectiveInstallRoot(
      selected,
      { id: "owner/other", commit, installRoot: "core" },
      true,
    ),
    undefined,
  );
  assert.equal(effectiveInstallRoot(selected, row, false), undefined);
  for (const root of [
    "../core",
    "/core",
    "core/",
    ".",
    "core/node_modules/x",
    ".git",
    "",
  ])
    assert.throws(
      () => checkedInstallRoots({ schema: 1, pins: [{ ...pin, root }] }),
      /relative path/,
      root,
    );
  assert.throws(
    () =>
      checkedInstallRoots({ schema: 1, pins: [pin, { ...pin, root: "lib" }] }),
    /Duplicate install root pin/,
  );
  assert.throws(
    () =>
      checkedInstallRoots({ schema: 1, pins: [{ ...pin, commit: "main" }] }),
    /full commit/,
  );
  // The checked-in policy is valid and selects what it says.
  const checkedIn = checkedInstallRoots(
    JSON.parse(
      readFileSync(
        new URL("../sweep/install-roots.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const manifest = JSON.parse(
    readFileSync(new URL("../sweep/repos-120.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(
    manifest
      .filter((repo) => installRootFor(checkedIn, repo))
      .map((repo) => [repo.id, installRootFor(checkedIn, repo)]),
    [["ionic-team/ionic-framework", "core"]],
  );
});

test("a configured root must be a tracked, independent npm root", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-install-roots-"));
  try {
    const cases = [
      [{}, undefined],
      [{ "a/package-lock.json": null }, "missing-lockfile"],
      [
        { "package.json": { name: "r", workspaces: ["a"] } },
        "ancestor-workspaces",
      ],
      [
        { "a/package.json": { name: "a", workspaces: ["x"] } },
        "root-declares-workspaces",
      ],
      [{ "a/pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, "not-npm"],
      [
        { "a/.npmrc": "registry=https://example.invalid/\n" },
        "project-npm-config",
      ],
    ];
    for (const [index, [files, reason]] of cases.entries()) {
      const root = join(scratch, String(index));
      const all = {
        "package.json": { name: "r" },
        "a/package.json": { name: "a" },
        "a/package-lock.json": emptyLock("a"),
        ...files,
      };
      write(
        root,
        Object.fromEntries(
          Object.entries(all).filter(([, text]) => text !== null),
        ),
      );
      const git = (...args) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=f",
            "-c",
            "user.email=f@example.invalid",
            "-c",
            "core.hooksPath=/dev/null",
            ...args,
          ],
          { cwd: root },
        ).toString();
      git("init", "--quiet");
      git("add", "-A");
      git("commit", "--quiet", "-m", "fixture");
      const listing = git("ls-tree", "-rz", "--full-tree", "HEAD");
      assert.equal(
        await installRootProblem(root, listing, "a"),
        reason,
        JSON.stringify(files),
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test(
  "pnpm 12 gives each checkout its own store; earlier pnpm copies from the shared one",
  {
    skip:
      `${process.platform}-${process.arch}` !== "linux-x64" &&
      "the sweep's pinned pnpm 12.0.0 is a Linux x64 program",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "sweep-pnpm-store-"));
    try {
      const cache = join(scratch, "install-cache");
      const checkout = async (name, manifest, lock) => {
        const root = join(scratch, "work", name, "checkout");
        await mkdir(root, { recursive: true });
        await writeFile(join(root, "package.json"), json(manifest));
        if (lock) await writeFile(join(root, "pnpm-lock.yaml"), lock);
        return root;
      };
      const store = async (root) => {
        const { args } = await installation(root, scratch);
        return args[args.indexOf("--store-dir") + 1];
      };
      const lock9 = "lockfileVersion: '9.0'\n";
      for (const declared of ["pnpm@12.0.0", "pnpm@12.25.1"]) {
        const one = await checkout(
          `one-${declared}`,
          { packageManager: declared },
          lock9,
        );
        const two = await checkout(
          `two-${declared}`,
          { packageManager: declared },
          lock9,
        );
        const first = await store(one);
        assert.ok(
          first.startsWith(join(cache, "pnpm-checkout-stores") + "/"),
          declared,
        );
        assert.notEqual(first, await store(two));
        // The same checkout under another spelling of its path reuses its store.
        const alias = join(scratch, `alias-${declared}`);
        await symlink(one, alias);
        assert.equal(await store(alias), first);
      }
      for (const manifest of [{}, { packageManager: "pnpm@11.20.0" }]) {
        const one = await checkout(
          `old-one-${manifest.packageManager}`,
          manifest,
          lock9,
        );
        const two = await checkout(
          `old-two-${manifest.packageManager}`,
          manifest,
          lock9,
        );
        assert.equal(await store(one), join(cache, "pnpm"));
        assert.equal(await store(two), join(cache, "pnpm"));
      }
      const git = await checkout(
        "git",
        { packageManager: "pnpm@12.0.0" },
        "resolution: {tarball: git+https://example.invalid/project.git}\n",
      );
      assert.deepEqual(await installation(git, scratch), {
        manager: "pnpm",
        status: "unsupported",
        reason: "git-dependency",
      });
      const missing = await checkout("missing", {
        packageManager: "pnpm@12.0.0",
      });
      assert.deepEqual(await installation(missing, scratch), {
        status: "unsupported",
        reason: "missing-lockfile",
      });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
