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
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkedInstallRoots,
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
    writeFileSync(join(root, "core/yarn.lock"), "# yarn lockfile v1\n");
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "untracked-lockfile",
    );
    rmSync(join(root, "core/yarn.lock"));
    mkdirSync(join(root, "core/node_modules"));
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "existing-node-modules",
    );
    rmSync(join(root, "core/node_modules"), { recursive: true });
    // Tracked paths can still be replaced on disk: never followed outside.
    rmSync(join(root, "core"), { recursive: true });
    symlinkSync(outside, join(root, "core"));
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "not-a-directory",
    );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
    );
    assert.equal(
      await installRootProblem(root, listing, "core"),
      "root-workspaces",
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
      const run = (installRoots) =>
        runRepository(
          { ...repo, ...(installRoots && { installRoots }) },
          release,
          scratch,
          1800,
          true,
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
            installed: ["broken", "core", "nolock"].filter((path) =>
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

      const plain = await run();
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

      // No configured root prepared: the graph is the root-only one.
      const none = await run(["nolock"]);
      assert.equal(none.outcome, "finished", JSON.stringify(none.failure));
      assert.equal(none.install.preparation, "root-only");
      assert.deepEqual(none.install.appliedRoots, []);
      assert.deepEqual(none.install.missingPreparation, ["nolock"]);
      const noneUse = used(none);
      assert.deepEqual(noneUse.installed, []);
      assert.equal(noneUse.links["core/src/use.ts"].resolution, "unresolved");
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
