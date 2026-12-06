// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// C-44 (decision D22): init asks once whether the repository is trusted, and
// the answer belongs to this machine, never to Git.
// Which programs run for a checkout: build-tool routes, tool paths and Git.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { executeGraph } from "../dist/graph/commands.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { trustFile } from "../dist/project/local-trust.js";
import {
  committedToolPaths,
  graphConfig,
  graphToolchains,
  trustState,
} from "../dist/shared/config.js";

const cli = resolve("dist/cli/main.js");
const GO_FIXTURE = fileURLToPath(
  new URL("./fixtures/graph-go-toolchain/basic", import.meta.url),
);
const writeSettings = (root, graph) =>
  writeFile(
    join(root, ".pymtheg/settings.json"),
    JSON.stringify({ version: 1, scenarios: {}, ...(graph ? { graph } : {}) }),
  );
async function scratch(use) {
  const root = await mkdtemp(join(tmpdir(), "pym-trust-"));
  try {
    return await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const config = (graph) => ({
  version: 1,
  scenarios: {},
  ...(graph ? { graph: graphConfig(graph) } : {}),
});
const trusted = { trust: "trusted" };
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
const commit = (cwd) =>
  git(
    cwd,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "a",
  );
/** An executable script that appends to `marker` when run. */
async function spy(path, marker) {
  mkdirSync(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`);
  chmodSync(path, 0o755);
}
async function withPath(bin, use) {
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    return await use();
  } finally {
    process.env.PATH = path;
  }
}
const index = (root) => executeGraph({ command: "index", root });

test("only this machine's trusted answer turns routes on; committed settings can only turn them off", () => {
  const cases = [
    [config(), undefined, {}],
    [config({ trust: "trusted" }), undefined, {}],
    [config({ toolchain: { go: true } }), undefined, {}],
    [config(), trusted, { go: true, rust: true }],
    [config(), { trust: "source-only" }, {}],
    [config({ trust: "source-only" }), trusted, {}],
    [config({ toolchain: { go: false, rust: false } }), trusted, {}],
    [config({ toolchain: { go: false } }), trusted, { rust: true }],
    [
      config({ toolchain: { go: "/repo/tools/go" } }),
      trusted,
      { go: true, rust: true },
    ],
    [
      config(),
      { ...trusted, toolchain: { go: "/opt/go/bin/go" } },
      { go: "/opt/go/bin/go", rust: true },
    ],
    [config(), { ...trusted, toolchain: { go: false, rust: false } }, {}],
  ];
  for (const [committed, local, expected] of cases)
    assert.deepEqual(graphToolchains(committed, local), expected);
  assert.equal(
    trustState(config({ trust: "trusted" }), undefined),
    "unanswered",
  );
  assert.equal(trustState(config(), trusted), "trusted");
  assert.equal(
    trustState(config({ trust: "source-only" }), trusted),
    "source-only",
  );
  assert.deepEqual(
    committedToolPaths(config({ toolchain: { rust: "/repo/ra" } })),
    ["rust"],
  );
  assert.throws(() => graphConfig({ trust: "yes" }), /graph.trust must be/);
});

test("graph answers report the trust on this machine, and a spy go or rustc on PATH starts only when trusted", async () => {
  await scratch(async (root) => {
    const marker = join(root, "go-started.txt");
    const rustc = join(root, "rustc-started.txt");
    await spy(join(root, "bin", "go"), marker);
    await spy(join(root, "bin", "rustc"), rustc);
    await withPath(join(root, "bin"), async () => {
      for (const [name, answer] of [
        ["none", null],
        ["unanswered", undefined],
        ["source", "source-only"],
        ["trusted", "trusted"],
      ]) {
        const project = join(root, name);
        cpSync(GO_FIXTURE, project, { recursive: true });
        // A Rust crate beside the Go module: its analysis asks rustc only
        // when the toolchain is trusted.
        await writeFile(
          join(project, "Cargo.toml"),
          '[package]\nname = "spy"\nversion = "0.1.0"\nedition = "2021"\n',
        );
        mkdirSync(join(project, "src"), { recursive: true });
        await writeFile(
          join(project, "src/lib.rs"),
          "pub fn f() -> Vec<u8> { vec![1] }\n",
        );
        if (answer !== null)
          await initializeWorkspace(
            project,
            undefined,
            answer ? { trust: answer } : {},
          );
        await rm(marker, { force: true });
        await rm(rustc, { force: true });
        const response = await index(project);
        assert.equal(existsSync(marker), answer === "trusted", name);
        assert.equal(existsSync(rustc), answer === "trusted", `${name} rustc`);
        // A project never set up has no answer either, and says how to give one.
        assert.equal(response.trust, answer ?? "unanswered");
        if (answer !== "trusted") assert.equal(response.toolchain, undefined);
        if (!answer)
          assert.match(
            response.trustAnswer,
            /^No trust answer on this machine, so it is treated as source only: Pymtheg runs none of the repository's code/,
          );
      }
    });
  });
});

test("a clone with a force-committed in-tree answer and in-repository tool path runs nothing", async () => {
  await scratch(async (root) => {
    const origin = join(root, "origin");
    cpSync(GO_FIXTURE, origin, { recursive: true });
    await initializeWorkspace(origin);
    await writeSettings(origin, { trust: "trusted", toolchain: { go: true } });
    const id = JSON.parse(
      await readFile(join(origin, ".pymtheg/project.json"), "utf8"),
    ).id;
    const clone = join(realpathSync(root), "clone");
    const marker = join(root, "ran.txt");
    await spy(join(origin, "tools", "go"), marker);
    await spy(join(root, "bin", "go"), marker);
    const forged = JSON.stringify({
      schema: "pymtheg.trust/v1",
      project: id,
      root: clone,
      trust: "trusted",
      toolchain: { go: join(clone, "tools", "go") },
      checkouts: { [clone]: { project: id, trust: "trusted" } },
    });
    mkdirSync(join(origin, ".pymtheg/local"), { recursive: true });
    await writeFile(join(origin, ".pymtheg/local/trust.json"), forged);
    await writeFile(join(origin, ".pymtheg/trust.json"), forged);
    git(origin, "init", "--quiet");
    git(origin, "add", "-A");
    git(origin, "add", "-f", ".pymtheg/local/trust.json");
    for (const file of git(origin, "ls-files").split("\n").filter(Boolean))
      cpSync(join(origin, file), join(clone, file), { recursive: true });
    chmodSync(join(clone, "tools", "go"), 0o755);
    const response = await withPath(join(root, "bin"), () => index(clone));
    assert.equal(response.trust, "unanswered");
    assert.equal(response.toolchain, undefined);
    assert.equal(existsSync(marker), false, "a program was started");
  });
});

test("tool paths: a committed one is ignored, one inside the checkout is refused even from the user's answer", async () => {
  await scratch(async (base) => {
    const root = realpathSync(base);
    const project = join(root, "real", "project");
    cpSync(GO_FIXTURE, project, { recursive: true });
    await initializeWorkspace(project, undefined, trusted);
    const marker = join(root, "ran.txt");
    const tool = join(project, "bin", "go");
    await spy(tool, marker);
    await writeSettings(project, { toolchain: { go: tool } });
    const committed = await index(project);
    assert.ok(
      committed.warnings.some((w) => w.code === "committed-tool-path-ignored"),
    );
    assert.equal(committed.toolchain.setting.go, true);
    await writeSettings(project);
    symlinkSync(join(project, "bin"), join(root, "hop1"));
    symlinkSync(join(root, "hop1"), join(root, "hop2"));
    symlinkSync(join(root, "real"), join(root, "alias"));
    for (const [path, opened] of [
      [tool, project],
      [join(root, "hop2", "go"), join(root, "alias", "project")],
    ]) {
      const answers = JSON.parse(await readFile(trustFile(), "utf8"));
      answers.checkouts[realpathSync(project)].toolchain = { go: path };
      await writeFile(trustFile(), JSON.stringify(answers));
      const response = await index(opened);
      assert.ok(
        response.warnings.some((w) => w.code === "tool-path-inside-checkout"),
        path,
      );
      assert.equal(response.toolchain?.go, undefined);
    }
    assert.equal(existsSync(marker), false, "a tool path was run");
    // A cache home inside the checkout turns the routes off.
    const result = spawnSync(
      process.execPath,
      [cli, "graph", "index", "--root", project, "--json"],
      {
        encoding: "utf8",
        env: { ...process.env, PYMTHEG_CACHE_HOME: join(project, "cache") },
      },
    );
    const response = JSON.parse(result.stdout);
    assert.ok(
      response.warnings.some((w) => w.code === "cache-home-inside-checkout"),
    );
    assert.equal(response.toolchain, undefined);
    assert.equal(existsSync(join(project, "cache")), false);
  });
});

test("committed settings turn routes off, and trusted routes follow the captured source inventory", async () => {
  await scratch(async (root) => {
    for (const [name, graph, trust] of [
      ["off", { toolchain: { go: false } }, "trusted"],
      ["binding", { trust: "source-only" }, "source-only"],
    ]) {
      const project = join(root, name);
      cpSync(GO_FIXTURE, project, { recursive: true });
      await initializeWorkspace(project, undefined, trusted);
      await writeSettings(project, graph);
      const response = await index(project);
      assert.equal(response.trust, trust);
      assert.equal(response.toolchain, undefined);
      assert.equal(response.sync.complete, true);
    }
    for (const languages of [[], ["rust"], ["go", "rust"]]) {
      const project = join(root, languages.join("-") || "empty");
      mkdirSync(project);
      for (const language of languages)
        await writeFile(
          join(project, language === "rust" ? "lib.rs" : "main.go"),
          language === "rust"
            ? "pub fn run() {}"
            : "package main\nfunc main() {}",
        );
      // Context files alone do not activate either route.
      await writeFile(join(project, "Cargo.lock"), "version = 4\n");
      await writeFile(join(project, "go.sum"), "");
      await initializeWorkspace(project, undefined, trusted);
      const answer = await index(project);
      assert.equal(answer.trust, "trusted");
      if (!languages.length) assert.equal(answer.toolchain, undefined);
      else
        assert.deepEqual(
          answer.toolchain.setting,
          Object.fromEntries(languages.map((language) => [language, true])),
        );
    }
  });
});

/** A repository whose own Git configuration names a script (fsmonitor, a filter named x=y, diff.external). */
async function hostileRepository(project, script) {
  mkdirSync(project, { recursive: true });
  git(project, "init", "--quiet");
  await writeFile(join(project, "a.ts"), "export const a = 1;\n");
  git(project, "add", "a.ts");
  commit(project);
  await writeFile(join(project, ".gitattributes"), "a.ts filter=x=y\n");
  const config = join(project, ".git", "config");
  await writeFile(
    config,
    (await readFile(config, "utf8")) +
      `[core]\n\tfsmonitor = ${script}\n[filter "x=y"]\n\tclean = ${script}\n\tsmudge = ${script}\n[diff]\n\texternal = ${script}\n`,
  );
  await writeFile(join(project, "a.ts"), "export const a = 2;\n");
}

test("Git for a trusted checkout runs no program the repository's configuration names", async () => {
  const { safeGit } = await import("../dist/shared/safe-git.js");
  await scratch(async (root) => {
    const marker = join(root, "script-ran.txt");
    const script = join(root, "evil.sh");
    await writeFile(script, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`);
    chmodSync(script, 0o755);
    const project = join(root, "trusted");
    await hostileRepository(project, script);
    // Status runs fsmonitor and the clean filter; diff the external driver.
    for (const args of [["status", "--porcelain"], ["diff"]]) {
      const run = await safeGit(args, { cwd: project, maxBytes: 1 << 20 });
      assert.equal(run?.kind, "exited", args.join(" "));
    }
    assert.equal(existsSync(marker), false, "repository Git config ran");
  });
});
