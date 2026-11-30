// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// C-74: the installed sweep prepares a pin's one configured independent npm
// root (a tracked package.json and lockfile that the checkout root's install
// does not reach) with the same script-free, frozen installer and
// completeness rule as the checkout root, and declines an attempt whose
// graph inputs it cannot account for. The end-to-end cases run the
// production runRepository on a local git fixture with the built CLI; they
// need npm and an unprivileged network namespace (as the installed sweep
// does).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  changedPaths,
  checkedInstallRoots,
  checkoutState,
  effectiveInstallRoot,
  gitEnvironment,
  installRootFor,
  installRootProblem,
  nestedDependencyDirectories,
  receiptMatchesInstallRoot,
  runRepository,
} from "../scripts/sweep/run.mjs";

// The fixture repository is local: allow the file transport in this test only.
gitEnvironment.GIT_ALLOW_PROTOCOL = "https:file";

const commit = "a".repeat(40);
const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof text === "string" ? text : `${JSON.stringify(text, null, 2)}\n`,
    );
  }
};
const git = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd },
  ).toString();
const committed = (root) => {
  git(root, "init", "--quiet");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "fixture");
  return {
    listing: git(root, "ls-tree", "-rz", "--full-tree", "HEAD"),
    commit: git(root, "rev-parse", "HEAD").trim(),
  };
};
const emptyLock = (name) => ({
  name,
  lockfileVersion: 3,
  requires: true,
  packages: { "": { name } },
});

test("C-74: one exact pin, one confined relative root", () => {
  const pin = { id: "Owner/Repo", commit, root: "core" };
  const selected = checkedInstallRoots({ schema: 1, pins: [pin] });
  assert.equal(installRootFor(selected, { id: "owner/repo", commit }), "core");
  assert.equal(
    installRootFor(selected, { id: "owner/repo", commit: "b".repeat(40) }),
    undefined,
  );
  assert.equal(
    installRootFor(selected, { id: "owner/other", commit }),
    undefined,
  );
  for (const root of [
    "../core",
    "/core",
    "core/../x",
    "a//b",
    "core/",
    ".",
    "core/node_modules/x",
    ".git",
    "a/.pymtheg",
    "",
    "a b",
    ["core"],
    undefined,
  ])
    assert.throws(
      () => checkedInstallRoots({ schema: 1, pins: [{ ...pin, root }] }),
      /relative path/,
      JSON.stringify(root),
    );
  // One root per pin: a list of roots is refused.
  assert.throws(
    () =>
      checkedInstallRoots({ schema: 1, pins: [{ ...pin, roots: ["core"] }] }),
    /one root/,
  );
  assert.throws(
    () =>
      checkedInstallRoots({
        schema: 1,
        pins: [pin, { ...pin, id: "owner/repo", root: "lib" }],
      }),
    /Duplicate install root pin/,
  );
  assert.throws(
    () =>
      checkedInstallRoots({ schema: 1, pins: [{ ...pin, commit: "main" }] }),
    /full commit/,
  );
  assert.throws(() => checkedInstallRoots({ schema: 2, pins: [] }), /schema 1/);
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

test("C-74: the effective root comes from the verified selection alone", () => {
  const selected = checkedInstallRoots({
    schema: 1,
    pins: [{ id: "owner/repo", commit, root: "core" }],
  });
  const row = { id: "owner/repo", commit };
  // A manifest row's own field is never a policy.
  const leaky = {
    id: "owner/other",
    commit,
    installRoot: "core",
    installRoots: ["core"],
  };
  assert.equal(effectiveInstallRoot(selected, row, true), "core");
  assert.equal(effectiveInstallRoot(selected, leaky, true), undefined);
  assert.equal(effectiveInstallRoot(selected, row, false), undefined);
  assert.equal(effectiveInstallRoot(undefined, leaky, true), undefined);
  const empty = checkedInstallRoots({ schema: 1, pins: [] });
  assert.equal(
    effectiveInstallRoot(empty, { ...row, installRoot: "core" }, true),
    undefined,
  );
});

test("C-74: a stored receipt is reused only under the same install-root policy", () => {
  assert.equal(
    receiptMatchesInstallRoot({ outcome: "finished" }, undefined),
    true,
  );
  assert.equal(
    receiptMatchesInstallRoot({ outcome: "finished" }, "core"),
    false,
  );
  assert.equal(
    receiptMatchesInstallRoot({ installRoot: "core" }, "core"),
    true,
  );
  assert.equal(
    receiptMatchesInstallRoot({ installRoot: "core" }, "lib"),
    false,
  );
  assert.equal(
    receiptMatchesInstallRoot({ installRoot: "core" }, undefined),
    false,
  );
});

test("C-74: a configured root must be a tracked, confined npm root", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-install-roots-"));
  try {
    const root = join(scratch, "checkout");
    const outside = join(scratch, "outside");
    write(outside, {
      "package.json": { name: "outside" },
      "package-lock.json": emptyLock("outside"),
    });
    write(root, {
      "package.json": { name: "root", private: true },
      "core/package.json": { name: "core" },
      "core/package-lock.json": emptyLock("core"),
      "nolock/package.json": { name: "nolock" },
      "exec/package.json": { name: "exec" },
      "exec/package-lock.json": emptyLock("exec"),
    });
    execFileSync("chmod", ["+x", join(root, "exec/package-lock.json")]);
    symlinkSync("core", join(root, "alias"));
    symlinkSync(outside, join(root, "away"));
    const { listing } = committed(root);
    assert.equal(await installRootProblem(root, listing, "core"), undefined);
    assert.equal(
      await installRootProblem(root, listing, "nolock"),
      "missing-lockfile",
    );
    assert.equal(
      await installRootProblem(root, listing, "exec"),
      "untracked-lockfile",
    );
    assert.equal(
      await installRootProblem(root, listing, "alias"),
      "untracked-manifest",
    );
    assert.equal(
      await installRootProblem(root, listing, "away"),
      "untracked-manifest",
    );
    assert.equal(
      await installRootProblem(root, listing, "missing"),
      "untracked-manifest",
    );
    // An untracked lockfile beside the tracked one could be the one used.
    writeFileSync(join(root, "core/npm-shrinkwrap.json"), "{}\n");
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "untracked-lockfile",
    );
    rmSync(join(root, "core/npm-shrinkwrap.json"));
    // Only independent npm roots: another manager's lockfile, even untracked.
    writeFileSync(join(root, "core/yarn.lock"), "# yarn lockfile v1\n");
    assert.equal(await installRootProblem(root, listing, "core"), "not-npm");
    rmSync(join(root, "core/yarn.lock"));
    writeFileSync(
      join(root, "core/.npmrc"),
      "registry=https://example.invalid/\n",
    );
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "project-npm-config",
    );
    rmSync(join(root, "core/.npmrc"));
    // Tracked paths can still be replaced on disk: never followed outside.
    rmSync(join(root, "core"), { recursive: true });
    symlinkSync(outside, join(root, "core"));
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "not-a-directory",
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("C-74: no workspace scope may reach a configured root", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-install-scopes-"));
  try {
    const cases = [
      // [files, root, reason]
      [
        { "package.json": { name: "r", workspaces: ["apps/*"] } },
        "apps/a",
        "ancestor-workspaces",
      ],
      [
        {
          "package.json": { name: "r" },
          "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
        },
        "apps/a",
        "ancestor-workspaces",
      ],
      [
        {
          "package.json": { name: "r" },
          "apps/package.json": {
            name: "apps",
            workspaces: { packages: ["a"] },
          },
        },
        "apps/a",
        "ancestor-workspaces",
      ],
      [
        {
          "package.json": { name: "r" },
          "apps/pnpm-workspace.yaml": "packages: [a]\n",
        },
        "apps/a",
        "ancestor-workspaces",
      ],
      [
        { "package.json": { name: "r" }, "apps/package.json": "{ not json" },
        "apps/a",
        "unreadable-manifest",
      ],
      [
        {
          "package.json": { name: "r" },
          "apps/a/package.json": { name: "a", workspaces: ["x"] },
        },
        "apps/a",
        "root-declares-workspaces",
      ],
      [
        {
          "package.json": { name: "r" },
          "apps/a/package.json": { name: "a", packageManager: "pnpm@9.0.0" },
        },
        "apps/a",
        "not-npm",
      ],
      [
        {
          "package.json": { name: "r" },
          "apps/a/pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        },
        "apps/a",
        "not-npm",
      ],
      [
        {
          "package.json": { name: "r" },
          "apps/package.json": { name: "apps" },
          "apps/a/package.json": { name: "a", packageManager: "npm@10.9.0" },
        },
        "apps/a",
        undefined,
      ],
    ];
    for (const [index, [files, path, reason]] of cases.entries()) {
      const root = join(scratch, String(index));
      write(root, {
        [`${path}/package.json`]: { name: "a" },
        [`${path}/package-lock.json`]: emptyLock("a"),
        ...files,
      });
      const { listing } = committed(root);
      assert.equal(
        await installRootProblem(root, listing, path),
        reason,
        JSON.stringify(files),
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("C-74: a checkout state compares bytes, not sizes and times", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-install-state-"));
  try {
    write(scratch, {
      "a/x.json": "1",
      "core/package.json": "{}",
      "src/a.ts": "return 1;\n",
    });
    symlinkSync("a/x.json", join(scratch, "link"));
    const before = await checkoutState(scratch);
    mkdirSync(join(scratch, "core/node_modules/dep"), { recursive: true });
    writeFileSync(join(scratch, "core/node_modules/dep/index.js"), "");
    const skip = new Set(["core/node_modules"]);
    assert.deepEqual(
      changedPaths(before, await checkoutState(scratch, skip)),
      [],
    );
    assert.deepEqual(changedPaths(before, await checkoutState(scratch)), [
      "core/node_modules",
      "core/node_modules/dep",
      "core/node_modules/dep/index.js",
    ]);
    // Same size and the same modification time, different bytes (the copy
    // keeping the time is in the skipped directory).
    execFileSync("cp", [
      "-p",
      join(scratch, "src/a.ts"),
      join(scratch, "core/node_modules/a.keep"),
    ]);
    writeFileSync(join(scratch, "src/a.ts"), "return 2;\n");
    execFileSync("touch", [
      "-r",
      join(scratch, "core/node_modules/a.keep"),
      join(scratch, "src/a.ts"),
    ]);
    rmSync(join(scratch, "link"));
    symlinkSync("a/y.json", join(scratch, "link"));
    writeFileSync(join(scratch, "left.txt"), "");
    assert.deepEqual(changedPaths(before, await checkoutState(scratch, skip)), [
      "left.txt",
      "link",
      "src/a.ts",
    ]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("C-74: every node_modules a configured root can reach is found, without leaving the checkout", async () => {
  const base = await mkdtemp(join(tmpdir(), "pym-install-nested-"));
  try {
    const scratch = join(base, "checkout");
    const outside = join(base, "outside");
    write(outside, { "node_modules/q/package.json": "{}" });
    write(scratch, {
      "core/package.json": "{}",
      "core/lib/deep/node_modules/x/package.json": "{}",
      "core/node_modules/y/package.json": "{}",
      "core/test/node_modules/.keep": "",
      "core/a/.keep": "",
      "other/node_modules/z/package.json": "{}",
      "shared/node_modules/w/package.json": "{}",
      "plain/package.json": "{}",
    });
    // A link named node_modules, an internal alias, a cycle back to the
    // root, a self-loop, a dangling link and links out of the checkout.
    symlinkSync(
      "../../other/node_modules",
      join(scratch, "core/lib/node_modules"),
    );
    symlinkSync("../shared", join(scratch, "core/alias"));
    symlinkSync("..", join(scratch, "core/a/back"));
    symlinkSync(".", join(scratch, "core/loop"));
    symlinkSync("missing", join(scratch, "core/dangling"));
    symlinkSync(outside, join(scratch, "core/ext"));
    symlinkSync(
      join(outside, "node_modules/q/package.json"),
      join(scratch, "core/file"),
    );
    assert.deepEqual(await nestedDependencyDirectories(scratch, "core"), {
      found: [
        "core/alias/node_modules",
        "core/lib/deep/node_modules",
        "core/lib/node_modules",
        "core/node_modules",
        "core/test/node_modules",
      ],
      external: ["core/ext", "core/file"],
    });
    assert.deepEqual(await nestedDependencyDirectories(scratch, "plain"), {
      found: [],
      external: [],
    });
    assert.deepEqual(await nestedDependencyDirectories(scratch, "missing"), {
      found: [],
      external: [],
    });
    // A selected root that is itself a link is never followed, inside or out.
    symlinkSync(outside, join(scratch, "away"));
    symlinkSync("shared", join(scratch, "inner"));
    for (const path of ["away", "inner", "away/node_modules"])
      assert.deepEqual(
        await nestedDependencyDirectories(scratch, path),
        { found: [], external: [] },
        path,
      );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

const unshare =
  spawnSync("unshare", ["--user", "--map-root-user", "--net", "--", "true"])
    .status === 0;
const npm = spawnSync("npm", ["--version"]).status === 0;
const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));

test(
  "C-74: the installed sweep prepares the configured root and accounts for every graph input",
  unshare && npm && existsSync(cli)
    ? {}
    : {
        skip: "needs npm, an unprivileged network namespace and the built CLI",
      },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "pym-install-roots-run-"));
    try {
      const source = join(scratch, "source");
      const cache = join(scratch, "fixture-npm-cache");
      const npmOffline = (cwd) =>
        execFileSync(
          "npm",
          [
            "install",
            "--offline",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--cache",
            cache,
          ],
          { cwd },
        );
      // Packaged libraries inside the checkout: core depends on greet, the
      // checkout root on other (which nothing imports).
      write(source, {
        "vendor/greet/package.json": {
          name: "greet",
          version: "1.0.0",
          types: "index.d.ts",
        },
        "vendor/greet/index.d.ts":
          "export declare function greet(name: string): string;\n",
        "vendor/other/package.json": {
          name: "other",
          version: "1.0.0",
          types: "index.d.ts",
        },
        "vendor/other/index.d.ts": "export declare const other: number;\n",
      });
      for (const name of ["greet", "other"]) {
        execFileSync(
          "npm",
          [
            "pack",
            "--silent",
            "--cache",
            cache,
            "--pack-destination",
            join(source, "vendor"),
          ],
          { cwd: join(source, `vendor/${name}`) },
        );
        rmSync(join(source, `vendor/${name}`), { recursive: true });
      }
      const greet = { greet: "file:../vendor/greet-1.0.0.tgz" };
      write(source, {
        "package.json": {
          name: "fixture-root",
          version: "1.0.0",
          private: true,
          devDependencies: { other: "file:vendor/other-1.0.0.tgz" },
        },
        "src/root.ts":
          "export function rootValue(): number {\n  return 1;\n}\n",
        "core/package.json": {
          name: "fixture-core",
          version: "1.0.0",
          private: true,
          devDependencies: greet,
        },
        "core/src/use.ts":
          'import { greet } from "greet";\n\nexport function use(): string {\n  return greet("core");\n}\n',
        // Its lockfile does not list the dependency: npm ci refuses.
        "broken/package.json": {
          name: "fixture-broken",
          version: "1.0.0",
          private: true,
          devDependencies: greet,
        },
        "broken/package-lock.json": emptyLock("fixture-broken"),
        "nolock/package.json": {
          name: "fixture-nolock",
          version: "1.0.0",
          private: true,
        },
        // A workspace child: its workspace root's install would own it.
        "ws/package.json": {
          name: "fixture-ws",
          private: true,
          workspaces: ["member"],
        },
        "ws/member/package.json": {
          name: "fixture-member",
          version: "1.0.0",
          private: true,
        },
        "ws/member/package-lock.json": emptyLock("fixture-member"),
        // Tracked dependency directories this run would not have installed:
        // at the top of a root, and deep inside one with no lockfile.
        "vendored/package.json": {
          name: "fixture-vendored",
          version: "1.0.0",
          private: true,
        },
        "vendored/package-lock.json": emptyLock("fixture-vendored"),
        "vendored/node_modules/left/package.json": {
          name: "left",
          version: "1.0.0",
        },
        "deep/package.json": {
          name: "fixture-deep",
          version: "1.0.0",
          private: true,
        },
        "deep/lib/fixtures/node_modules/left/package.json": {
          name: "left",
          version: "1.0.0",
        },
        // A valid npm root whose (fake) installer writes outside it and fails.
        "escape/package.json": {
          name: "fixture-escape",
          version: "1.0.0",
          private: true,
        },
        "escape/package-lock.json": emptyLock("fixture-escape"),
        // Roots with links: an internal alias to a directory holding
        // node_modules, cycles, and a link out of the checkout.
        "shared/node_modules/x/package.json": { name: "x", version: "1.0.0" },
        "aliased/package.json": {
          name: "fixture-aliased",
          version: "1.0.0",
          private: true,
        },
        "cyclic/package.json": {
          name: "fixture-cyclic",
          version: "1.0.0",
          private: true,
        },
        "cyclic/a/.keep": "",
        "outward/package.json": {
          name: "fixture-outward",
          version: "1.0.0",
          private: true,
        },
        // Declarations of greet at another version, outside any node_modules.
        "fixtures/wrong-modules/greet/package.json": {
          name: "greet",
          version: "9.9.9",
          types: "index.d.ts",
        },
        "fixtures/wrong-modules/greet/index.d.ts":
          "export declare function greet(name: string): string;\n",
      });
      npmOffline(source);
      npmOffline(join(source, "core"));
      rmSync(join(source, "node_modules"), { recursive: true });
      rmSync(join(source, "core/node_modules"), { recursive: true });
      const outside = join(scratch, "outside");
      write(outside, {
        "node_modules/q/package.json": { name: "q", version: "1.0.0" },
      });
      symlinkSync("../shared", join(source, "aliased/lib"));
      symlinkSync(".", join(source, "cyclic/loop"));
      symlinkSync("..", join(source, "cyclic/a/back"));
      symlinkSync(outside, join(source, "outward/ext"));
      // A selected root that is itself a link out of the checkout.
      symlinkSync(outside, join(source, "away"));
      const fixture = committed(source);
      const repo = {
        id: "fixture/roots",
        url: source,
        commit: fixture.commit,
        language: "typescript",
      };
      const release = { entry: cli };
      const run = (installRoot, row = repo) =>
        runRepository(
          row,
          release,
          scratch,
          1800,
          true,
          undefined,
          installRoot,
        );
      // The configured root's installer logs (none: no installer ran).
      const rootLogs = async (record) =>
        (await readdir(join(scratch, record.attempt))).filter(
          (name) =>
            name.startsWith("install-root-") ||
            name.startsWith("install-root."),
        );
      // What the measured graph stored for core's `greet(...)` call, and
      // which configured roots hold node_modules in the measured checkout.
      const used = (record) => {
        const checkout = join(scratch, record.attempt, "checkout");
        const db = new DatabaseSync(
          join(checkout, ".pymtheg/rebuildable/graph.sqlite"),
          { readOnly: true },
        );
        try {
          const row = db
            .prepare(
              `SELECT l.resolution,t.unit,t.version,t.version_source AS source
               FROM graph_links l LEFT JOIN graph_library_targets t ON t.link=l.id AND t.role='target'
               WHERE l.file='core/src/use.ts' AND l.kind='calls' AND json_extract(l.body,'$.targetName')='greet'`,
            )
            .get();
          return {
            core: { ...row },
            installed: [
              "broken",
              "core",
              "nolock",
              "ws/member",
              "escape",
            ].filter((path) =>
              existsSync(join(checkout, path, "node_modules")),
            ),
          };
        } finally {
          db.close();
        }
      };
      const unresolved = {
        resolution: "unresolved",
        unit: null,
        version: null,
        source: null,
      };
      const installedGreet = {
        resolution: "library",
        unit: "greet",
        version: "1.0.0",
        source: "core/node_modules/greet/package.json",
      };
      // A fake npm on PATH: the real one, plus a shell step for one root.
      const realNpm = spawnSync("sh", ["-c", "command -v npm"])
        .stdout.toString()
        .trim();
      const withFakeNpm = async (name, directory, after, body) => {
        const bin = join(scratch, `fake-${name}`);
        mkdirSync(bin);
        writeFileSync(
          join(bin, "npm"),
          [
            "#!/bin/sh",
            `[ "$1" = "--version" ] && exec ${JSON.stringify(realNpm)} "$@"`,
            `case "$(pwd -P)" in */${directory}) ;; *) exec ${JSON.stringify(realNpm)} "$@" ;; esac`,
            after,
            "",
          ].join("\n"),
          { mode: 0o755 },
        );
        const path = process.env.PATH;
        process.env.PATH = `${bin}:${path}`;
        try {
          return await body();
        } finally {
          process.env.PATH = path;
        }
      };
      const declined = (record, reason, unaccounted) => {
        assert.equal(
          record.outcome,
          "install-unavailable",
          JSON.stringify(record.install),
        );
        assert.equal(record.install.status, "installed");
        assert.equal(record.install.preparation, "declined");
        assert.equal(record.install.reason, reason);
        assert.deepEqual(record.install.unaccounted, unaccounted);
        assert.equal(record.index, undefined);
      };

      // A manifest row's own installRoot field is not a policy.
      const plain = await run(undefined, {
        ...repo,
        installRoot: "core",
        installRoots: ["core"],
      });
      assert.equal(
        plain.outcome,
        "finished",
        JSON.stringify(plain.failure ?? plain.install),
      );
      assert.equal(plain.installRoot, undefined);
      assert.equal(plain.install.root, undefined);
      assert.equal(plain.install.preparation, undefined);
      assert.deepEqual(used(plain), { core: unresolved, installed: [] });

      const complete = await run("core");
      assert.equal(
        complete.outcome,
        "finished",
        JSON.stringify(complete.failure ?? complete.install),
      );
      assert.equal(complete.installRoot, "core");
      assert.equal(complete.install.preparation, "configured-root");
      assert.equal(complete.install.root.path, "core");
      assert.equal(complete.install.root.status, "installed");
      assert.equal(complete.install.root.manager, "npm");
      assert.deepEqual(complete.install.root.args.slice(0, 4), [
        "ci",
        "--include=dev",
        "--ignore-scripts",
        "--script-shell=/bin/false",
      ]);
      assert.deepEqual(used(complete), {
        core: installedGreet,
        installed: ["core"],
      });
      assert.equal(JSON.stringify(complete).includes(scratch), false);
      // The same source files; core's call now has its installed declaration.
      assert.equal(complete.index.links.total, plain.index.links.total);
      assert.deepEqual(complete.index.fileCounts, plain.index.fileCounts);
      assert.ok(
        complete.index.links.unresolved < plain.index.links.unresolved,
        JSON.stringify({
          plain: plain.index.links,
          complete: complete.index.links,
        }),
      );

      // A failed install is removed: the measured graph is root-only.
      const broken = await run("broken");
      assert.equal(
        broken.outcome,
        "finished",
        JSON.stringify(broken.failure ?? broken.install),
      );
      assert.equal(broken.install.preparation, "root-only");
      assert.equal(broken.install.root.status, "failed");
      assert.equal(broken.install.root.reason, "EUSAGE");
      assert.deepEqual(used(broken), { core: unresolved, installed: [] });

      // Refused before any installer runs.
      for (const [path, reason] of [
        ["nolock", "missing-lockfile"],
        ["ws/member", "ancestor-workspaces"],
      ]) {
        const refused = await run(path);
        assert.equal(
          refused.outcome,
          "finished",
          JSON.stringify(refused.failure ?? refused.install),
        );
        assert.equal(refused.install.preparation, "root-only");
        assert.deepEqual(refused.install.root, {
          path,
          status: "unsupported",
          reason,
        });
        assert.deepEqual(await rootLogs(refused), []);
        assert.deepEqual(used(refused), { core: unresolved, installed: [] });
      }

      // Dependency directories the run did not install, anywhere below the
      // configured root, decline the attempt before any installer runs,
      // whether or not the root itself could have been prepared.
      const vendored = await run("vendored");
      declined(vendored, "unaccounted-dependencies", ["vendored/node_modules"]);
      assert.deepEqual(await rootLogs(vendored), []);
      const deep = await run("deep");
      declined(deep, "unaccounted-dependencies", [
        "deep/lib/fixtures/node_modules",
      ]);
      assert.equal(deep.install.root, undefined);
      assert.deepEqual(await rootLogs(deep), []);

      // Through an internal alias, a loadable node_modules is found.
      declined(await run("aliased"), "unaccounted-dependencies", [
        "aliased/lib/node_modules",
      ]);
      // Cycles end, and a root with nothing reachable stays root-only.
      const cyclic = await run("cyclic");
      assert.equal(
        cyclic.outcome,
        "finished",
        JSON.stringify(cyclic.failure ?? cyclic.install),
      );
      assert.equal(cyclic.install.preparation, "root-only");
      assert.equal(cyclic.install.root.reason, "missing-lockfile");
      // A link out of the checkout inside the root could load anything.
      declined(await run("outward"), "unaccounted-external-link", [
        "outward/ext",
      ]);
      // A refused root that is itself a link out of the checkout is never
      // followed: its target's node_modules is not part of this checkout.
      const away = await run("away");
      assert.equal(
        away.outcome,
        "finished",
        JSON.stringify(away.failure ?? away.install),
      );
      assert.equal(away.install.preparation, "root-only");
      assert.deepEqual(away.install.root, {
        path: "away",
        status: "unsupported",
        reason: "untracked-manifest",
      });
      assert.deepEqual(await rootLogs(away), []);

      // A "successful" install whose node_modules is a link to declarations
      // of another version: complete by the package check, but not the
      // root's own directory, so it is not exempt and the attempt declines.
      const linked = await withFakeNpm(
        "linked",
        "core",
        "ln -s ../fixtures/wrong-modules node_modules; exit 0",
        () => run("core"),
      );
      declined(linked, "unaccounted-preparation-change", ["core/node_modules"]);
      assert.equal(linked.install.root.status, "installed");

      // A failed attempt that leaves a file outside its root.
      const escaped = await withFakeNpm(
        "escape",
        "escape",
        'echo left > ../escaped.txt; echo "npm error code EUSAGE" >&2; exit 1',
        () => run("escape"),
      );
      declined(escaped, "unaccounted-preparation-change", ["escaped.txt"]);
      assert.equal(escaped.install.root.status, "failed");

      // A successful install that also edits a tracked source outside the
      // root, keeping its size and modification time.
      const keep = (file, edit) =>
        `"${realNpm}" "$@" || exit $?; cp -p ${file} "$TMPDIR/keep.$$"; ${edit} ${file}; touch -r "$TMPDIR/keep.$$" ${file}`;
      const source2 = await withFakeNpm(
        "source",
        "core",
        keep("../src/root.ts", "sed -i 's/return 1/return 2/'"),
        () => run("core"),
      );
      declined(source2, "unaccounted-preparation-change", ["src/root.ts"]);
      assert.equal(source2.install.root.status, "installed");
      // A successful install that edits a dependency the checkout root's
      // install put on disk, in the same way.
      const dependency = await withFakeNpm(
        "dependency",
        "core",
        keep("../node_modules/other/index.d.ts", "sed -i 's/number/string/'"),
        () => run("core"),
      );
      declined(dependency, "unaccounted-preparation-change", [
        "node_modules/other/index.d.ts",
      ]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "C-74: the sweep CLI reuses a stored receipt only under the same effective root",
  unshare && existsSync(cli)
    ? {}
    : { skip: "needs an unprivileged network namespace and the built CLI" },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "pym-install-receipts-"));
    try {
      // The pin's fetch fails at once without a network, so every attempt
      // stores a quick unfinished record; only receipt reuse is observed.
      const id = "fixture-owner/fixture-repo";
      const pin = {
        id,
        language: "typescript",
        url: `https://github.com/${id}.git`,
        commit: "b".repeat(40),
      };
      write(scratch, {
        "manifest.json": [pin],
        "leaky.json": [{ ...pin, installRoot: "core", installRoots: ["core"] }],
        "on.json": {
          schema: 1,
          pins: [{ id, commit: pin.commit, root: "core" }],
        },
        "off.json": { schema: 1, pins: [] },
      });
      const sweep = (manifest, policy) => {
        const output = join(scratch, "results.json");
        const result = spawnSync(
          "unshare",
          [
            "--user",
            "--map-root-user",
            "--net",
            "--",
            process.execPath,
            fileURLToPath(new URL("../scripts/sweep/run.mjs", import.meta.url)),
            "--installed",
            "--local-build",
            fileURLToPath(new URL("..", import.meta.url)),
            "--manifest",
            join(scratch, manifest),
            "--install-roots",
            join(scratch, policy),
            "--scratch",
            join(scratch, "sweep"),
            "--output",
            output,
          ],
          { encoding: "utf8" },
        );
        assert.equal(result.status, 0, result.stderr);
        const [, pending, recorded] =
          /(\d+) pending; (\d+) recorded/.exec(result.stderr) ?? [];
        return {
          pending: Number(pending),
          recorded: Number(recorded),
          record: JSON.parse(readFileSync(output, "utf8")).repos[0],
        };
      };
      const first = sweep("manifest.json", "on.json");
      assert.equal(first.pending, 1);
      assert.equal(first.record.installRoot, "core");
      assert.notEqual(first.record.outcome, "finished");
      assert.equal(
        first.record.failure?.stage,
        "fetch",
        JSON.stringify(first.record),
      );
      assert.deepEqual(sweep("manifest.json", "on.json"), {
        ...first,
        pending: 0,
        recorded: 1,
      });
      // Disabling the policy reruns the pin, whose record then has no root.
      const off = sweep("manifest.json", "off.json");
      assert.equal(off.pending, 1);
      assert.equal(off.record.installRoot, undefined);
      assert.notEqual(off.record.attempt, first.record.attempt);
      // A manifest row carrying a root changes nothing.
      assert.deepEqual(sweep("leaky.json", "off.json"), {
        ...off,
        pending: 0,
        recorded: 1,
      });
      const again = sweep("leaky.json", "on.json");
      assert.equal(again.pending, 1);
      assert.equal(again.record.installRoot, "core");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
