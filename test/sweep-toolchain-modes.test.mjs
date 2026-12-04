// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// C-43 review B2: since C-44 only this machine's trust answer turns a
// toolchain route on, and a committed setting can only turn one off. Each of
// the sweep's toolchain modes runs end to end (scripts/sweep/run.mjs
// runRepository) on a small fixture in a local git repository with the
// built CLI: init answers --trust in the isolated configuration folder, and
// the route is used. Needs the real tool on PATH; skipped otherwise.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gitEnvironment, runRepository } from "../scripts/sweep/run.mjs";

// The fixture repository is local: allow the file transport in this test only.
gitEnvironment.GIT_ALLOW_PROTOCOL = "https:file";

const onPath = (name) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .some((dir) => dir && existsSync(join(dir, name)));

const GO = {
  "go.mod": "module example.com/fixture\n\ngo 1.22\n",
  "a.go": "package fixture\n\nfunc A() int { return B() }\n",
  "b.go": "package fixture\n\nfunc B() int { return 1 }\n",
};
const RUST = fileURLToPath(
  new URL("./fixtures/graph-rust-toolchain/basic", import.meta.url),
);

for (const [mode, tool] of [
  ["go", "go"],
  ["rust", "rust-analyzer"],
])
  test(
    `C-43 review: the sweep's ${mode} toolchain mode turns the route on through this machine's trust answer`,
    onPath(tool) ? {} : { skip: `no ${tool} on PATH` },
    async () => {
      const scratch = await mkdtemp(join(tmpdir(), "pym-sweep-mode-"));
      try {
        const source = join(scratch, "source");
        if (mode === "go")
          for (const [path, text] of Object.entries(GO)) {
            mkdirSync(dirname(join(source, path)), { recursive: true });
            writeFileSync(join(source, path), text);
          }
        else cpSync(RUST, source, { recursive: true });
        const git = (...args) =>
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
            { cwd: source },
          )
            .toString()
            .trim();
        git("init", "--quiet");
        git("add", "-A");
        git("commit", "--quiet", "-m", "fixture");
        const commit = git("rev-parse", "HEAD");
        const record = await runRepository(
          { id: `fixture/${mode}`, url: source, commit, language: mode },
          {
            entry: fileURLToPath(
              new URL("../dist/cli/main.js", import.meta.url),
            ),
          },
          scratch,
          1800,
          false,
          mode,
        );
        assert.equal(
          record.outcome,
          "finished",
          JSON.stringify(record.failure ?? record.outcome),
        );
        assert.equal(
          record.toolchain?.state,
          "used",
          JSON.stringify(record.toolchain),
        );
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
  );

// C-109: the sweep's non-interactive binding of declared compiler inputs. A
// parent pins a child crate as an unpopulated Git link; the runner fetches
// the parent only, answers --trust, records the declaration through the
// CLI's machine-local setting, and the route uses it. Without it Cargo
// cannot load the path dependency and no answer is applied.
test(
  "C-109: the sweep binds a pin's declared Git-link inputs through the trust setting; without them the route answers nothing",
  onPath("rust-analyzer") ? {} : { skip: "no rust-analyzer on PATH" },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "pym-sweep-inputs-"));
    try {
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
        )
          .toString()
          .trim();
      const write = (root, files) => {
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(root, path)), { recursive: true });
          writeFileSync(join(root, path), text);
        }
      };
      const child = join(scratch, "child");
      write(child, {
        "Cargo.toml":
          '[package]\nname = "child"\nversion = "0.1.0"\nedition = "2021"\n',
        "src/lib.rs": "pub fn answer() -> u8 {\n    1\n}\n",
      });
      git(child, "init", "--quiet");
      git(child, "add", "-A");
      git(child, "commit", "--quiet", "-m", "child");
      const childCommit = git(child, "rev-parse", "HEAD");
      const files = join(scratch, "inputs", "child");
      mkdirSync(files, { recursive: true });
      execFileSync("sh", [
        "-c",
        'git -C "$1" archive HEAD | tar -x -C "$2"',
        "sh",
        child,
        files,
      ]);
      const commitObject = join(scratch, "inputs", "child.commit");
      writeFileSync(
        commitObject,
        execFileSync("git", ["-C", child, "cat-file", "commit", "HEAD"]),
      );
      const source = join(scratch, "source");
      write(source, {
        "Cargo.toml":
          '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nchild = { path = "vendor/child" }\n',
        "Cargo.lock":
          'version = 4\n\n[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "child",\n]\n\n[[package]]\nname = "child"\nversion = "0.1.0"\n',
        "src/lib.rs": "pub fn caller() -> u8 {\n    child::answer()\n}\n",
      });
      git(source, "init", "--quiet");
      git(source, "add", "-A");
      git(
        source,
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${childCommit},vendor/child`,
      );
      git(source, "commit", "--quiet", "-m", "parent");
      const commit = git(source, "rev-parse", "HEAD");
      const declaration = join(scratch, "inputs", "declaration.json");
      writeFileSync(
        declaration,
        JSON.stringify({
          version: 1,
          gitlinks: [{ path: "vendor/child", files, commitObject }],
        }),
      );
      const repo = {
        id: "fixture/gitlink",
        url: source,
        commit,
        language: "rust",
      };
      const release = {
        entry: fileURLToPath(new URL("../dist/cli/main.js", import.meta.url)),
      };
      const plain = await runRepository(
        repo,
        release,
        scratch,
        1800,
        false,
        "rust",
      );
      assert.equal(plain.outcome, "finished", JSON.stringify(plain.failure));
      assert.notEqual(plain.toolchain.state, "used");
      assert.equal(plain.toolchain.inputs, undefined);
      const bound = await runRepository(
        repo,
        release,
        scratch,
        1800,
        false,
        "rust",
        undefined,
        declaration,
      );
      assert.equal(bound.outcome, "finished", JSON.stringify(bound.failure));
      if (
        bound.toolchain.state === "unavailable" &&
        /rust-src/.test(bound.toolchain.reason)
      )
        return;
      assert.equal(
        bound.toolchain.state,
        "used",
        JSON.stringify(bound.toolchain),
      );
      assert.deepEqual(
        bound.toolchain.inputs.gitlinks.map((g) => [g.path, g.commit]),
        [["vendor/child", childCommit]],
      );
      assert.equal(bound.toolchain.cached, false);
      assert.equal(bound.warmToolchainCached, true);
      assert.equal(bound.warmToolchainSameKey, true);
      assert.match(bound.rustInputs.declaration, /^[0-9a-f]{64}$/);
      assert.equal(JSON.stringify(bound).includes(scratch), false);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
