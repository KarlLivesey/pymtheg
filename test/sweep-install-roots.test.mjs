// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// C-74: the installed sweep prepares a pin's configured independent package
// roots (a tracked package.json and lockfile that the checkout root's
// install does not reach) with the same script-free, frozen installer and
// completeness rule as the root. The end-to-end case runs the production
// runRepository on a local git fixture with the built CLI; it needs npm and
// an unprivileged network namespace (as the installed sweep does).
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
  effectiveInstallRoots,
  gitEnvironment,
  installRootProblem,
  installRootsFor,
  receiptMatchesInstallRoots,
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

test("C-74: only exact pins with confined relative roots are selected", () => {
  const pin = { id: "Owner/Repo", commit, roots: ["packages/b", "core"] };
  const selected = checkedInstallRoots({ schema: 1, pins: [pin] });
  assert.deepEqual(installRootsFor(selected, { id: "owner/repo", commit }), [
    "core",
    "packages/b",
  ]);
  assert.equal(
    installRootsFor(selected, { id: "owner/repo", commit: "b".repeat(40) }),
    undefined,
  );
  assert.equal(
    installRootsFor(selected, { id: "owner/other", commit }),
    undefined,
  );
  for (const path of [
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
  ])
    assert.throws(
      () =>
        checkedInstallRoots({ schema: 1, pins: [{ ...pin, roots: [path] }] }),
      /relative path/,
      path,
    );
  for (const roots of [
    ["core", "core/sub"],
    ["packages/b/c", "packages"],
  ])
    assert.throws(
      () => checkedInstallRoots({ schema: 1, pins: [{ ...pin, roots }] }),
      /Overlapping install roots/,
      roots.join(","),
    );
  // A shared name prefix is not containment.
  assert.deepEqual(
    installRootsFor(
      checkedInstallRoots({
        schema: 1,
        pins: [{ ...pin, roots: ["core", "core-b"] }],
      }),
      { id: "owner/repo", commit },
    ),
    ["core", "core-b"],
  );
  assert.throws(
    () =>
      checkedInstallRoots({ schema: 1, pins: [{ ...pin, roots: ["a", "a"] }] }),
    /Duplicate install root/,
  );
  assert.throws(
    () =>
      checkedInstallRoots({
        schema: 1,
        pins: [pin, { ...pin, id: "owner/repo" }],
      }),
    /Duplicate install root pin/,
  );
  assert.throws(
    () =>
      checkedInstallRoots({ schema: 1, pins: [{ ...pin, commit: "main" }] }),
    /full commit/,
  );
  assert.throws(
    () => checkedInstallRoots({ schema: 1, pins: [{ ...pin, roots: [] }] }),
    /non-empty/,
  );
  assert.throws(() => checkedInstallRoots({ schema: 2, pins: [] }), /schema 1/);
  const checkedIn = JSON.parse(
    readFileSync(
      new URL("../sweep/install-roots.json", import.meta.url),
      "utf8",
    ),
  );
  const manifest = JSON.parse(
    readFileSync(new URL("../sweep/repos-120.json", import.meta.url), "utf8"),
  );
  const configured = manifest.filter((repo) =>
    installRootsFor(checkedInstallRoots(checkedIn), repo),
  );
  assert.deepEqual(
    configured.map(({ id }) => id),
    ["ionic-team/ionic-framework"],
  );
});

test("C-74: the effective roots come from the verified selection alone", () => {
  const selected = checkedInstallRoots({
    schema: 1,
    pins: [{ id: "owner/repo", commit, roots: ["core"] }],
  });
  const row = { id: "owner/repo", commit };
  // A manifest row's own field is never a policy.
  const leaky = { id: "owner/other", commit, installRoots: ["core"] };
  assert.deepEqual(effectiveInstallRoots(selected, row, true), ["core"]);
  assert.equal(effectiveInstallRoots(selected, leaky, true), undefined);
  assert.equal(effectiveInstallRoots(selected, row, false), undefined);
  assert.equal(effectiveInstallRoots(undefined, leaky, true), undefined);
  const empty = checkedInstallRoots({ schema: 1, pins: [] });
  assert.equal(
    effectiveInstallRoots(empty, { ...row, installRoots: ["core"] }, true),
    undefined,
  );
});

test("C-74: a stored receipt is reused only under the same install-root policy", () => {
  assert.equal(
    receiptMatchesInstallRoots({ outcome: "finished" }, undefined),
    true,
  );
  assert.equal(
    receiptMatchesInstallRoots({ outcome: "finished" }, ["core"]),
    false,
  );
  assert.equal(
    receiptMatchesInstallRoots({ installRoots: ["core"] }, ["core"]),
    true,
  );
  assert.equal(
    receiptMatchesInstallRoots({ installRoots: ["core"] }, ["core", "docs"]),
    false,
  );
  assert.equal(
    receiptMatchesInstallRoots({ installRoots: ["core"] }, undefined),
    false,
  );
});

test("C-74: a configured root must be tracked, confined and outside root workspaces", async () => {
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

test("C-74: a checkout state sees changes outside the skipped directories", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-install-state-"));
  try {
    write(scratch, { "a/x.json": "1", "core/package.json": "{}" });
    const before = await checkoutState(scratch);
    mkdirSync(join(scratch, "core/node_modules/dep"), { recursive: true });
    writeFileSync(join(scratch, "core/node_modules/dep/index.js"), "");
    assert.deepEqual(
      changedPaths(
        before,
        await checkoutState(scratch, new Set(["core/node_modules"])),
      ),
      [],
    );
    assert.deepEqual(changedPaths(before, await checkoutState(scratch)), [
      "core/node_modules",
      "core/node_modules/dep",
      "core/node_modules/dep/index.js",
    ]);
    writeFileSync(join(scratch, "a/x.json"), "22");
    writeFileSync(join(scratch, "left.txt"), "");
    assert.deepEqual(
      changedPaths(
        before,
        await checkoutState(scratch, new Set(["core/node_modules"])),
      ),
      ["a/x.json", "left.txt"],
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

const unshare =
  spawnSync("unshare", ["--user", "--map-root-user", "--net", "--", "true"])
    .status === 0;
const npm = spawnSync("npm", ["--version"]).status === 0;
const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));

test(
  "C-74: the installed sweep prepares configured independent roots and reports each nested outcome",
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
      // A packaged library inside the checkout, depended on by core only.
      write(source, {
        "vendor/greet/package.json": {
          name: "greet",
          version: "1.0.0",
          types: "index.d.ts",
        },
        "vendor/greet/index.d.ts":
          "export declare function greet(name: string): string;\n",
      });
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
        { cwd: join(source, "vendor/greet") },
      );
      rmSync(join(source, "vendor/greet"), { recursive: true });
      const dependency = { greet: "file:../vendor/greet-1.0.0.tgz" };
      write(source, {
        "package.json": {
          name: "fixture-root",
          version: "1.0.0",
          private: true,
        },
        "package-lock.json": emptyLock("fixture-root"),
        "src/root.ts":
          "export function rootValue(): number {\n  return 1;\n}\n",
        "core/package.json": {
          name: "fixture-core",
          version: "1.0.0",
          private: true,
          devDependencies: dependency,
        },
        "core/src/use.ts":
          'import { greet } from "greet";\n\nexport function use(): string {\n  return greet("core");\n}\n',
        // Its lockfile does not list the dependency: npm ci refuses.
        "broken/package.json": {
          name: "fixture-broken",
          version: "1.0.0",
          private: true,
          devDependencies: dependency,
        },
        "broken/package-lock.json": emptyLock("fixture-broken"),
        "broken/src/use.ts":
          'import { greet } from "greet";\n\nexport const value = greet("broken");\n',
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
        // A tracked dependency directory this run would not have installed.
        "vendored/package.json": {
          name: "fixture-vendored",
          version: "1.0.0",
          private: true,
        },
        "vendored/node_modules/left/package.json": {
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
      });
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
        { cwd: join(source, "core") },
      );
      rmSync(join(source, "core/node_modules"), { recursive: true });
      const fixture = committed(source);
      const repo = {
        id: "fixture/roots",
        url: source,
        commit: fixture.commit,
        language: "typescript",
      };
      const release = { entry: cli };
      const run = (installRoots, row = repo) =>
        runRepository(
          row,
          release,
          scratch,
          1800,
          true,
          undefined,
          installRoots,
        );
      // The nested installer logs an attempt wrote (none: no installer ran).
      const rootLogs = async (record) =>
        (await readdir(join(scratch, record.attempt))).filter((name) =>
          /^install-root-\d/.test(name),
        );

      // What the measured graph stored for each `greet(...)` call, and which
      // root's node_modules the record's checkout holds.
      const used = (record) => {
        const checkout = join(scratch, record.attempt, "checkout");
        const db = new DatabaseSync(
          join(checkout, ".pymtheg/rebuildable/graph.sqlite"),
          { readOnly: true },
        );
        try {
          const rows = db
            .prepare(
              `SELECT l.file,l.resolution,t.unit,t.version,t.version_source AS source
               FROM graph_links l LEFT JOIN graph_library_targets t
               ON t.link=l.id AND t.role='target'
               WHERE l.kind='calls' AND json_extract(l.body,'$.targetName')='greet'
               ORDER BY l.file`,
            )
            .all();
          return {
            links: Object.fromEntries(
              rows.map(({ file, ...row }) => [file, { ...row }]),
            ),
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
      const installedGreet = {
        resolution: "library",
        unit: "greet",
        version: "1.0.0",
        source: "core/node_modules/greet/package.json",
      };

      // A manifest row's own installRoots field is not a policy.
      const plain = await run(undefined, { ...repo, installRoots: ["core"] });
      assert.equal(
        plain.outcome,
        "finished",
        JSON.stringify(plain.failure ?? plain.install),
      );
      assert.equal(plain.installRoots, undefined);
      assert.equal(plain.install.roots, undefined);
      assert.equal(plain.install.preparation, undefined);
      const plainUse = used(plain);
      assert.deepEqual(plainUse.installed, []);
      assert.equal(plainUse.links["core/src/use.ts"].resolution, "unresolved");
      assert.equal(
        plainUse.links["broken/src/use.ts"].resolution,
        "unresolved",
      );

      const prepared = await run(["broken", "core", "nolock"]);
      assert.equal(
        prepared.outcome,
        "finished",
        JSON.stringify(prepared.failure ?? prepared.install),
      );
      assert.deepEqual(prepared.installRoots, ["broken", "core", "nolock"]);
      assert.equal(prepared.install.status, "installed");
      const roots = Object.fromEntries(
        prepared.install.roots.map((entry) => [entry.path, entry]),
      );
      assert.equal(roots.core.status, "installed", JSON.stringify(roots.core));
      assert.equal(roots.core.manager, "npm");
      assert.ok(roots.core.args.includes("--ignore-scripts"));
      assert.equal(roots.broken.status, "failed", JSON.stringify(roots.broken));
      assert.equal(roots.broken.reason, "EUSAGE");
      assert.deepEqual(roots.nolock, {
        path: "nolock",
        status: "unsupported",
        reason: "missing-lockfile",
      });
      // core stays installed beside the failed roots: the graph is partial
      // configured preparation, and the receipt names what it used.
      assert.equal(prepared.install.preparation, "partial-configured-roots");
      assert.deepEqual(prepared.install.appliedRoots, ["core"]);
      assert.deepEqual(prepared.install.missingPreparation, [
        "broken",
        "nolock",
      ]);
      const preparedUse = used(prepared);
      assert.deepEqual(preparedUse.installed, prepared.install.appliedRoots);
      assert.deepEqual(preparedUse.links["core/src/use.ts"], installedGreet);
      assert.equal(
        preparedUse.links["broken/src/use.ts"].resolution,
        "unresolved",
      );
      assert.equal(JSON.stringify(prepared).includes(scratch), false);

      const complete = await run(["core"]);
      assert.equal(
        complete.outcome,
        "finished",
        JSON.stringify(complete.failure ?? complete.install),
      );
      assert.equal(complete.install.preparation, "configured-roots");
      assert.deepEqual(complete.install.appliedRoots, ["core"]);
      assert.equal(complete.install.missingPreparation, undefined);
      const completeUse = used(complete);
      assert.deepEqual(completeUse.installed, ["core"]);
      assert.deepEqual(completeUse.links["core/src/use.ts"], installedGreet);

      // No configured root prepared: the graph is the root-only one. The
      // workspace child is refused before any nested installer runs.
      const none = await run(["nolock", "ws/member"]);
      assert.equal(none.outcome, "finished", JSON.stringify(none.failure));
      assert.equal(none.install.preparation, "root-only");
      assert.deepEqual(none.install.appliedRoots, []);
      assert.deepEqual(none.install.missingPreparation, [
        "nolock",
        "ws/member",
      ]);
      assert.deepEqual(none.install.roots, [
        { path: "nolock", status: "unsupported", reason: "missing-lockfile" },
        {
          path: "ws/member",
          status: "unsupported",
          reason: "ancestor-workspaces",
        },
      ]);
      assert.deepEqual(await rootLogs(none), []);
      const noneUse = used(none);
      assert.deepEqual(noneUse.installed, []);
      assert.equal(noneUse.links["core/src/use.ts"].resolution, "unresolved");

      // A dependency directory in a configured root that the run did not
      // install: the installed attempt is declined, before any nested
      // installer runs.
      const vendored = await run(["core", "vendored"]);
      assert.equal(
        vendored.outcome,
        "install-unavailable",
        JSON.stringify(vendored.install),
      );
      assert.equal(vendored.install.preparation, "declined");
      assert.equal(vendored.install.reason, "unaccounted-dependencies");
      assert.deepEqual(vendored.install.unaccounted, ["vendored"]);
      assert.equal(vendored.index, undefined);
      assert.deepEqual(await rootLogs(vendored), []);

      // A failed nested attempt that leaves a file outside its root: the
      // graph input cannot be accounted for, so the attempt is declined.
      const realNpm = spawnSync("sh", ["-c", "command -v npm"])
        .stdout.toString()
        .trim();
      const fake = join(scratch, "fake-bin");
      mkdirSync(fake);
      writeFileSync(
        join(fake, "npm"),
        [
          "#!/bin/sh",
          'case "$(pwd -P)" in */escape) [ "$1" = "--version" ] || { echo left > ../escaped.txt; echo "npm error code EUSAGE" >&2; exit 1; } ;; esac',
          `exec ${JSON.stringify(realNpm)} "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const path = process.env.PATH;
      process.env.PATH = `${fake}:${path}`;
      let escaped;
      try {
        escaped = await run(["core", "escape"]);
      } finally {
        process.env.PATH = path;
      }
      assert.equal(
        escaped.outcome,
        "install-unavailable",
        JSON.stringify(escaped.install),
      );
      assert.equal(escaped.install.preparation, "declined");
      assert.equal(escaped.install.reason, "unaccounted-preparation-change");
      assert.deepEqual(escaped.install.unaccounted, ["escaped.txt"]);
      assert.deepEqual(escaped.install.appliedRoots, ["core"]);
      assert.deepEqual(escaped.install.missingPreparation, ["escape"]);
      assert.equal(
        escaped.install.roots.find((root) => root.path === "escape").status,
        "failed",
      );
      assert.equal(escaped.index, undefined);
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
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "C-74: the sweep CLI reuses a stored receipt only under the same effective roots",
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
        "leaky.json": [{ ...pin, installRoots: ["core"] }],
        "on.json": {
          schema: 1,
          pins: [{ id, commit: pin.commit, roots: ["core"] }],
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
      assert.deepEqual(first.record.installRoots, ["core"]);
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
      // Disabling the policy reruns the pin, whose record then has no roots.
      const off = sweep("manifest.json", "off.json");
      assert.equal(off.pending, 1);
      assert.equal(off.record.installRoots, undefined);
      assert.notEqual(off.record.attempt, first.record.attempt);
      // A manifest row carrying installRoots changes nothing.
      assert.deepEqual(sweep("leaky.json", "off.json"), {
        ...off,
        pending: 0,
        recorded: 1,
      });
      const again = sweep("leaky.json", "on.json");
      assert.equal(again.pending, 1);
      assert.deepEqual(again.record.installRoots, ["core"]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
