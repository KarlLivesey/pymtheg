// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// C-44 (decision D22): init asks once whether the repository is trusted, and
// the answer belongs to this machine, never to Git.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  initializeWorkspace,
  checkoutTrust,
} from "../dist/project/workspace.js";
import {
  trustFile,
  readLocalTrust,
  revokeTrust,
  trustLockHooks,
  writeLocalTrust,
} from "../dist/project/local-trust.js";
import { insideCheckout } from "../dist/project/repository-programs.js";
import { askTrust, TrustCancelled } from "../dist/project/trust.js";
import * as agentWorkspace from "../dist/mcp/workspace.js";
import { knowAgent } from "../dist/mcp/saved-by.js";
import * as architectureAccess from "../dist/architecture/access.js";

const cli = resolve("dist/cli/main.js");
const settings = async (root) =>
  JSON.parse(await readFile(join(root, ".pymtheg/settings.json"), "utf8"));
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

test("the prompt: Enter trusts, n is source only, other answers ask again, ended input or Ctrl-C trusts nothing", async () => {
  const ask = async (...lines) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk) => (shown += chunk));
    const answer = askTrust(input, output);
    for (const line of lines) input.write(line + "\n");
    input.end();
    return { answer: await answer, shown };
  };
  const enter = await ask("");
  assert.equal(enter.answer, "trusted");
  assert.match(enter.shown, /^Do you trust this repository\?.*\[Y\/n\]/s);
  for (const [line, answer] of [
    ["n", "source-only"],
    ["NO", "source-only"],
    ["yes", "trusted"],
  ])
    assert.equal((await ask(line)).answer, answer);
  const retried = await ask("maybe", "n");
  assert.equal(retried.answer, "source-only");
  assert.match(retried.shown, /Answer "y" \(trusted\) or "n" \(source only\)/);
  assert.equal((await ask()).answer, "source-only");
  const output = new PassThrough();
  const controller = new AbortController();
  output.on("data", (chunk) => {
    if (String(chunk).includes("[Y/n]")) controller.abort();
  });
  await assert.rejects(
    askTrust(new PassThrough(), output, controller.signal),
    TrustCancelled,
  );
});

test("init records the answer in the user's own configuration, user-only, never under the checkout", async () => {
  await scratch(async (root) => {
    git(root, "init", "--quiet");
    const first = await initializeWorkspace(root, undefined, trusted);
    assert.equal(first.trust, "trusted");
    assert.equal(first.trustRecorded, true);
    assert.deepEqual(await settings(root), { version: 1, scenarios: {} });
    git(root, "add", "-A");
    assert.deepEqual(git(root, "ls-files").split("\n").filter(Boolean).sort(), [
      ".pymtheg/.gitignore",
      ".pymtheg/design/.gitattributes",
      ".pymtheg/design/.gitignore",
      ".pymtheg/project.json",
      ".pymtheg/settings.json",
    ]);
    const file = trustFile();
    assert.ok(file.startsWith(process.env.PYMTHEG_CONFIG_HOME));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o077, 0);
    const entry = JSON.parse(await readFile(file, "utf8")).checkouts[
      realpathSync(root)
    ];
    assert.equal(entry.trust, "trusted");
    assert.equal(
      entry.project,
      JSON.parse(await readFile(join(root, ".pymtheg/project.json"), "utf8"))
        .id,
    );
    // Re-running keeps it; a different answer is refused, also from a nested folder.
    const again = await initializeWorkspace(root);
    assert.equal(again.trust, "trusted");
    assert.equal(again.trustRecorded, false);
    await assert.rejects(
      initializeWorkspace(root, undefined, { trust: "source-only" }),
      /already "trusted"\. Init does not change it; run pymtheg trust --revoke/,
    );
    const nested = join(root, "sub", "dir");
    await mkdir(nested, { recursive: true });
    const inner = await initializeWorkspace(nested);
    assert.equal(inner.root, root);
    assert.equal(inner.trust, "trusted");
  });
});

test("a copied checkout, a symlinked path, another project at the path: keyed by real path and project id", async () => {
  await scratch(async (root) => {
    const a = join(root, "a");
    await initializeWorkspace(a, undefined, trusted);
    cpSync(a, join(root, "copy"), { recursive: true });
    assert.equal(await checkoutTrust(join(root, "copy")), "unanswered");
    symlinkSync(a, join(root, "link"));
    assert.equal(await checkoutTrust(join(root, "link")), "trusted");
    const b = join(root, "b");
    await initializeWorkspace(b, undefined, trusted);
    await rm(b, { recursive: true });
    await initializeWorkspace(b);
    assert.equal(await checkoutTrust(b), "unanswered");
    await initializeWorkspace(join(root, "copy"), undefined, {
      trust: "source-only",
    });
    assert.equal(await checkoutTrust(join(root, "copy")), "source-only");
    assert.equal(await checkoutTrust(a), "trusted");
  });
});

test("a corrupt or wrong-typed answer file is unanswered, never trusted, and is moved aside on the next write", async () => {
  await scratch(async (root) => {
    await initializeWorkspace(root, undefined, trusted);
    const file = trustFile();
    const good = await readFile(file, "utf8");
    const real = realpathSync(root);
    const id = JSON.parse(good).checkouts[real].project;
    const entry = (value) =>
      JSON.stringify({
        schema: "pymtheg.trust/v1",
        checkouts: { [real]: value },
      });
    for (const bad of [
      "{ not json",
      JSON.stringify({ schema: "other", checkouts: {} }),
      entry({ project: id, trust: "yes" }),
      entry({
        project: id,
        trust: "trusted",
        toolchain: { go: "relative/go" },
      }),
      entry({ project: 7, trust: "trusted" }),
    ]) {
      await writeFile(file, bad);
      assert.equal(await checkoutTrust(root), "unanswered", bad);
    }
    await writeFile(file, "{ not json");
    await writeLocalTrust(root, "trusted");
    const aside = readdirSync(dirname(file)).filter((n) =>
      n.startsWith("trust.json.corrupt-"),
    );
    const kept = join(dirname(file), aside.at(-1));
    assert.equal(await readFile(kept, "utf8"), "{ not json");
    assert.equal(statSync(kept).mode & 0o777, 0o600);
    assert.equal(await checkoutTrust(root), "trusted");
  });
});

test("concurrent writers keep each other's answers", async () => {
  await scratch(async (root) => {
    const projects = Array.from({ length: 6 }, (_, i) => join(root, `p${i}`));
    for (const project of projects) await initializeWorkspace(project);
    const spawnInit = (dir) =>
      new Promise((done, fail) =>
        spawn(process.execPath, [cli, "init", dir, "--trust"], {
          stdio: "ignore",
        }).on("exit", (code) =>
          code === 0 ? done() : fail(Error(`init exited ${code}`)),
        ),
      );
    await Promise.all([
      writeLocalTrust(projects[0], "source-only"),
      writeLocalTrust(projects[1], "trusted"),
      ...projects.slice(2).map(spawnInit),
    ]);
    assert.equal(await checkoutTrust(projects[0]), "source-only");
    for (const project of projects.slice(1))
      assert.equal(await checkoutTrust(project), "trusted");
    // Another writer looking for the lock reads the lock database for a
    // moment; releasing the lock must not fail while it does.
    const { DatabaseSync } = await import("node:sqlite");
    let reader;
    trustLockHooks.afterLock = async () => {
      reader = new DatabaseSync(
        join(dirname(trustFile()), "trust.lock.sqlite"),
      );
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM sqlite_master").get();
    };
    await revokeTrust(projects[0]);
    try {
      await writeLocalTrust(projects[0], "trusted");
    } finally {
      trustLockHooks.afterLock = undefined;
      reader?.exec("ROLLBACK");
      reader?.close();
    }
    assert.equal(await checkoutTrust(projects[0]), "trusted");
    // Another answer that comes in after this one has looked is not replaced.
    const file = JSON.parse(await readFile(trustFile(), "utf8"));
    file.checkouts[realpathSync(projects[0])].trust = "source-only";
    await revokeTrust(projects[0]);
    trustLockHooks.afterLock = () =>
      writeFile(trustFile(), JSON.stringify(file));
    try {
      await assert.rejects(
        initializeWorkspace(projects[0], undefined, trusted),
        /already "source-only"/,
      );
    } finally {
      trustLockHooks.afterLock = undefined;
    }
    assert.equal(await checkoutTrust(projects[0]), "source-only");
  });
});

test("pymtheg trust lists answers and --revoke removes one, also for a deleted checkout", async () => {
  await scratch(async (root) => {
    const run = (...args) =>
      spawnSync(process.execPath, [cli, "trust", ...args], {
        encoding: "utf8",
      });
    const listed = () =>
      JSON.parse(run("--list", "--format", "json").stdout).answers;
    const a = join(root, "a");
    await initializeWorkspace(a, undefined, trusted);
    assert.ok(
      listed().some((e) => e.root === realpathSync(a) && e.trust === "trusted"),
    );
    assert.match(run().stdout, /trusted\s+.*\/a$/m);
    assert.match(run("--format", "text").stdout, /^Trust answers/);
    assert.notEqual(run("--format", "yaml").status, 0);
    assert.match(run("--revoke", a).stdout, /Removed the trust answer/);
    assert.equal(await checkoutTrust(a), "unanswered");
    await initializeWorkspace(a, undefined, trusted);
    const real = realpathSync(a);
    await rm(a, { recursive: true });
    assert.match(run("--revoke", real).stdout, /Removed/);
    assert.equal(
      listed().some((e) => e.root === real),
      false,
    );
  });
});

test("a committed source-only binds: init cannot trust it and nothing runs whatever the local answer", async () => {
  await scratch(async (root) => {
    await initializeWorkspace(root);
    await writeSettings(root, { trust: "source-only" });
    await assert.rejects(
      initializeWorkspace(root, undefined, trusted),
      /says graph.trust "source-only": the repository allows no build tools/,
    );
    await writeLocalTrust(root, "trusted");
    assert.equal(await checkoutTrust(root), "source-only");
    // Refused, a project that was never set up is as it was.
    const other = join(root, "other");
    await mkdir(join(other, ".pymtheg"), { recursive: true });
    await writeSettings(other, { trust: "source-only" });
    await assert.rejects(
      initializeWorkspace(other, undefined, { ...trusted, own: true }),
      /says graph.trust "source-only"/,
    );
    assert.deepEqual(readdirSync(join(other, ".pymtheg")), ["settings.json"]);
  });
});

test("command-line init: flags answer, no terminal records source only and says so, a clone is asked once", async () => {
  const init = (args, env) =>
    spawnSync(process.execPath, [cli, "init", ...args], {
      encoding: "utf8",
      input: "",
      ...(env ? { env } : {}),
    });
  await scratch(async (root) => {
    const piped = init([join(root, "a")]);
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(
      piped.stdout,
      /No terminal to ask whether you trust this repository, so recorded source only\./,
    );
    assert.equal(await checkoutTrust(join(root, "a")), "source-only");
    const flagged = init([join(root, "b"), "--trust"]);
    assert.equal(flagged.status, 0, flagged.stderr);
    assert.match(
      flagged.stdout,
      /Trusted: the languages' official build tools/,
    );
    assert.equal(await checkoutTrust(join(root, "b")), "trusted");
    assert.equal((await settings(join(root, "b"))).graph, undefined);
    const both = init([join(root, "d"), "--trust", "--source-only"]);
    assert.notEqual(both.status, 0);
    assert.match(both.stderr, /Choose one of --trust and --source-only/);
    assert.equal(existsSync(join(root, "d", ".pymtheg")), false);
    const again = init([join(root, "b")]);
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout, /No terminal/);
    assert.match(
      init([join(root, "b"), "--source-only"]).stderr,
      /already "trusted"/,
    );
    const clone = join(root, "clone");
    for (const file of ["project.json", "settings.json", ".gitignore"])
      cpSync(join(root, "b/.pymtheg", file), join(clone, ".pymtheg", file));
    const before = await readFile(
      join(clone, ".pymtheg/settings.json"),
      "utf8",
    );
    assert.equal(await checkoutTrust(clone), "unanswered");
    const answered = init([clone, "--trust"]);
    assert.match(answered.stdout, /Already initialized/);
    assert.equal(await checkoutTrust(clone), "trusted");
    assert.equal(
      await readFile(join(clone, ".pymtheg/settings.json"), "utf8"),
      before,
    );
    // Configuration guards: a home inside the checkout, a test run without its isolated home.
    const e = join(root, "e");
    await initializeWorkspace(e);
    const inside = init([e, "--trust"], {
      ...process.env,
      PYMTHEG_CONFIG_HOME: join(e, "cfg"),
    });
    assert.notEqual(inside.status, 0);
    assert.match(inside.stderr + inside.stdout, /lies inside this checkout/);
    // Also a folder not made yet below a link in the checkout that points
    // outside it: the path as written passes through the checkout.
    const outside = join(root, "e-outside");
    await mkdir(outside);
    symlinkSync(outside, join(e, "out"));
    const through = init([e, "--trust"], {
      ...process.env,
      PYMTHEG_CONFIG_HOME: join(e, "out", "missing"),
    });
    assert.notEqual(through.status, 0);
    assert.match(through.stderr + through.stdout, /lies inside this checkout/);
    // Every walk the guard makes: the folder as written, its nearest
    // existing ancestor resolved, and the folder resolved.
    const g = join(root, "guard");
    const box = join(g, "checkout");
    const away = join(g, "away");
    for (const folder of [join(box, "inside"), away, join(away, "kept")])
      await mkdir(folder, { recursive: true });
    symlinkSync(join(box, "inside"), join(away, "in"));
    symlinkSync(join(away, "in"), join(away, "chain"));
    symlinkSync(join(box, "not-made"), join(away, "dangling-in"));
    symlinkSync(join(away, "kept"), join(box, "out"));
    symlinkSync(join(away, "gone"), join(box, "dangling-out"));
    symlinkSync(join(away, "gone"), join(away, "dangling-away"));
    const home = join(g, "home");
    await mkdir(home);
    symlinkSync(join(away, "kept"), join(home, ".cache"));
    for (const [folder, refused] of [
      [join(away, "in", "missing"), true],
      [join(away, "in", "a", "b", "c"), true],
      [join(away, "chain", "missing"), true],
      [join(away, "dangling-in", "missing"), true],
      [join(box, "inside", "missing"), true],
      [join(box, "out", "missing"), true],
      [join(box, "out"), true],
      [join(box, "dangling-out", "missing"), true],
      [join(away, "kept"), false],
      [join(away, "kept", "missing"), false],
      [join(away, "dangling-away", "missing"), false],
      [join(home, ".cache", "pymtheg"), false],
    ])
      assert.equal(insideCheckout(folder, box), refused, folder);
    const env = { ...process.env };
    delete env.PYMTHEG_CONFIG_HOME;
    const lost = init([e, "--trust"], {
      ...env,
      PYMTHEG_TEST: "1",
    });
    assert.notEqual(lost.status, 0);
    assert.match(
      lost.stderr + lost.stdout,
      /refusing to write the real trust answers from a test run/,
    );
    assert.equal(await checkoutTrust(e), "unanswered");
  });
});

test("Studio setup records the dialog's answer on this machine, or none", async () => {
  const { startStudio } = await import("../dist/studio/server.js");
  for (const [body, trust, recorded] of [
    [{ name: "Trusted", trust: "trusted" }, "trusted", true],
    [{ name: "No answer" }, "unanswered", false],
  ])
    await scratch(async (root) => {
      const studio = await startStudio({ path: root });
      const headers = { Authorization: "Bearer " + studio.token };
      try {
        const response = await fetch(
          new URL("/api/project/initialize", studio.url),
          {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        assert.equal(response.status, 200);
        const answer = await response.json();
        assert.equal(answer.trust, trust);
        assert.equal(answer.trustRecorded, recorded);
        assert.equal(await checkoutTrust(root), trust);
        assert.equal((await settings(root)).graph, undefined);
        const view = await (
          await fetch(new URL("/api/project", studio.url), { headers })
        ).json();
        assert.equal(view.trust, trust);
        assert.equal(view.trustAnswered?.kind, recorded ? "Studio" : undefined);
      } finally {
        await studio.close();
      }
    });
});

test("over MCP, the trust parameter answers a checkout (initialising one never set up), and a failed first write creates no .pymtheg", async () => {
  await scratch(async (root) => {
    await initializeWorkspace(root);
    const workspace = await agentWorkspace.openAgentWorkspace(root);
    // One character as one sees it, and a name that is kept short all the same.
    knowAgent(workspace, () => "e" + "\u0301".repeat(200_000));
    await agentWorkspace.answerTrust(workspace, "source-only");
    assert.equal(await checkoutTrust(root), "source-only");
    const { name } = (await readLocalTrust(root)).answered;
    assert.ok(name.length > 0 && name.length <= 241, String(name.length));
    await assert.rejects(
      agentWorkspace.answerTrust(workspace, "trusted"),
      /already "source-only"/,
    );
  });
  await scratch(async (root) => {
    // Trust on any call initialises a project never set up, and records it.
    const workspace = await agentWorkspace.openAgentWorkspace(root);
    await agentWorkspace.answerTrust(workspace, "trusted");
    assert.equal(await checkoutTrust(root), "trusted");
    // Who answered is kept with it; an answer from before says nothing of it.
    const { answered } = await readLocalTrust(root);
    assert.deepEqual([answered.kind, answered.name], ["agent", ""]);
    await revokeTrust(root);
    await writeLocalTrust(root, "trusted");
    assert.equal((await readLocalTrust(root)).answered, undefined);
    const listed = () =>
      spawnSync(process.execPath, [cli, "trust"], { encoding: "utf8" })
        .stdout.split("\n")
        .find((line) => line.includes(basename(root)));
    assert.doesNotMatch(listed(), /answered/);
    await revokeTrust(root);
    await writeLocalTrust(root, "trusted", { kind: "agent", name: "Kiln" });
    assert.match(
      listed(),
      /trusted +\S+ {2}\(answered by the agent Kiln, \d{4}-\d\d-\d\d\)/,
    );
  });
  await scratch(async (root) => {
    const workspace = await agentWorkspace.openAgentWorkspace(root);
    // A store write that fails before opening the store, then one that opens it.
    const write = (fails) => () =>
      architectureAccess.write(
        workspace.access.architecture,
        new AbortController().signal,
        async () => {
          if (fails) throw Error("missing input");
          return architectureAccess.open(workspace.access.architecture, true);
        },
      );
    await assert.rejects(
      agentWorkspace.writeWithTrust(workspace, "trusted", write(true)),
    );
    await assert.rejects(
      agentWorkspace.writeWithTrust(workspace, undefined, async () =>
        assert.fail("wrote"),
      ),
      /Do you trust this repository\?/,
    );
    assert.equal(existsSync(join(root, ".pymtheg")), false);
    await agentWorkspace.writeWithTrust(workspace, "trusted", write(false));
    assert.equal(await checkoutTrust(root), "trusted");
  });
});
