// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  cp,
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  chmod,
  stat,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  readWorkspace,
  findWorkspace,
  checkoutTrust,
  initializeWorkspace,
} from "../dist/project/workspace.js";
import { loadConfig } from "../dist/project/config.js";
const cliFile = resolve("dist/cli/main.js");
const model =
  "machine Ready { state done: Bool = false; event finish when !done { done = true; } invariant safe = true; }\n";
async function fixture(run) {
  const root = await mkdtemp(
    join(process.env.PYM_SCRATCH ?? tmpdir(), "r1b-init-"),
  );
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
function cli(root, ...args) {
  const result = spawnSync(process.execPath, [cliFile, ...args], {
    cwd: root,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return result;
}
function ok(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result;
}
function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
async function tree(root, excluded = new Set([".git"])) {
  const result = {};
  async function walk(path) {
    for (const entry of await readdir(join(root, path), {
      withFileTypes: true,
    })) {
      if (!path && excluded.has(entry.name)) continue;
      const key = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(key);
      else result[key] = await readFile(join(root, key), "utf8");
    }
  }
  await walk("");
  return result;
}
async function legacy(root) {
  const old = [".pymtheg-architecture", ".pymtheg-studio"];
  for (const name of old) {
    await mkdir(join(root, name));
    await writeFile(join(root, name, "poison.pym"), "INVALID DEAD DATA");
    await writeFile(join(root, name, "workspace.sqlite"), "NOT A DATABASE");
  }
  await writeFile(join(root, ".pymtheg.json"), "INVALID OLD SETTINGS");
  return old.concat(".pymtheg.json");
}
function notice(result, names) {
  const lines = result.stderr
    .split("\n")
    .filter((line) => line.includes("Unused legacy Pymtheg data"));
  assert.equal(lines.length, names.length ? 1 : 0, result.stderr);
  if (names.length) {
    for (const name of names) assert.equal(lines[0].split(name).length - 1, 1);
    assert.match(lines[0], /unused|Unused/);
    assert.match(lines[0], /safe to delete/);
  }
}
async function mcp(root, id) {
  const client = new Client({ name: "clean-init", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliFile, "mcp", root],
    cwd: root,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (b) => {
    stderr += b;
  });
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: "project_info",
      arguments: {},
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const view = result.structuredContent ?? JSON.parse(result.content[0].text);
    assert.equal(view.root, root);
    assert.equal(view.workspace.id, id);
    assert.doesNotMatch(stderr, /Unused legacy/);
  } finally {
    await client.close();
  }
}
async function studio(root, id) {
  const child = spawn(
    process.execPath,
    [cliFile, "studio", root, "--port", "0"],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "",
    stderr = "";
  const exited = new Promise((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );
  child.stderr.on("data", (b) => {
    stderr += b;
  });
  try {
    const url = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", () =>
        reject(Error(`Studio exited before readiness: ${output} ${stderr}`)),
      );
      child.stdout.on("data", (b) => {
        output += b;
        const match = /Open in Firefox: (http:\/\/[^\s]+)/.exec(output);
        if (match) resolve(new URL(match[1]));
      });
    });
    assert.match(output, /Pymtheg Studio/);
    const response = await fetch(new URL("/api/project", url), {
      headers: { Authorization: "Bearer " + url.hash.slice("#token=".length) },
    });
    assert.equal(response.status, 200);
    const view = await response.json();
    assert.equal(view.workspace.id, id);
    assert.equal(view.root, root);
    assert.doesNotMatch(stderr, /Unused legacy/);
  } finally {
    child.kill("SIGTERM");
    assert.equal((await exited).code, 0, stderr);
  }
}
async function diagnosis(root, id, old) {
  const result = ok(cli(root, "doctor", "--format", "json"));
  notice(result, old);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schema, "pymtheg.doctor/v1");
  assert.ok(Array.isArray(report.checks));
  for (const check of report.checks) {
    assert.equal(typeof check.name, "string");
    assert.ok(
      ["ready", "missing", "incompatible", "failed"].includes(check.status),
    );
    if (/project|metadata|storage/i.test(check.name))
      assert.equal(check.status, "ready", JSON.stringify(check));
  }
  // Doctor currently has tool checks only. Validate init's own state directly;
  // Java/TLC/Quint and built web assets are not initialization requirements.
  assert.equal((await readWorkspace(root)).id, id);
  assert.equal((await loadConfig(root)).config.version, 1);
}
async function graph(root) {
  await writeFile(
    join(root, "init_probe.go"),
    "package probe\nfunc InitProbe() {}\n",
  );
  const run = (...args) => {
    const result = ok(cli(root, "graph", ...args, "--root", root, "--json"));
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "ok");
    return report;
  };
  assert.equal(run("index").indexExists, true);
  assert.ok(
    run("search", "InitProbe", "--no-sync").data.matches.some(
      (symbol) =>
        symbol.name === "InitProbe" && symbol.file === "init_probe.go",
    ),
  );
}
async function commands(root, id, old) {
  await writeFile(join(root, "ready.pym"), model);
  await diagnosis(root, id, old);
  await graph(root);
  for (const command of ["check", "verify", "simulate"]) {
    const result = ok(
      cli(root, command, "ready.pym", "--entry", "Ready", "--format", "json"),
    );
    assert.doesNotMatch(result.stderr, /Unused legacy/);
  }
  ok(
    cli(
      root,
      "check",
      "ready.pym",
      "--check-scope",
      "project",
      "--format",
      "json",
    ),
  );
  await mcp(root, id);
  await studio(root, id);
  assert.ok((await stat(join(root, ".pymtheg/shared"))).isDirectory());
  assert.ok((await stat(join(root, ".pymtheg/rebuildable"))).isDirectory());
}

test("clean init writes only its metadata, is idempotent, and leaves legacy data alone", () =>
  fixture(async (scratch) => {
    for (const kind of [
      "empty-git",
      "non-git",
      "legacy-ignored",
      "path with spaces",
    ]) {
      const root = join(scratch, kind);
      await mkdir(root);
      if (kind !== "non-git") git(root, "init", "--quiet");
      const old = kind.startsWith("legacy") ? await legacy(root) : [];
      await writeFile(
        join(root, ".gitignore"),
        old.length
          ? ".pymtheg-architecture/\n.pymtheg-studio/\n"
          : "# existing rules\n*.build\n",
      );
      const before = await tree(root);
      const initialized = ok(cli(root, "init", ".", "--format", "json"));
      notice(initialized, old);
      assert.equal(JSON.parse(initialized.stdout).created, true);
      const after = await tree(root);
      for (const key of Object.keys(before))
        assert.equal(after[key], before[key], key);
      assert.deepEqual(
        Object.keys(after)
          .filter((key) => !(key in before))
          .sort(),
        [
          ".pymtheg/.gitignore",
          ".pymtheg/design/.gitattributes",
          ".pymtheg/design/.gitignore",
          ".pymtheg/project.json",
          ".pymtheg/settings.json",
        ],
      );
      const second = ok(cli(root, "init", "."));
      notice(second, old);
      assert.match(second.stdout, /Already initialized.*no metadata changes/s);
      assert.deepEqual(await tree(root), after);
      assert.match(second.stdout, /Commit .*project.json.*settings.json/);
      assert.match(second.stdout, /planning database.*stay local and ignored/);
      for (const command of ["doctor", "studio", "mcp"])
        assert.match(second.stdout, new RegExp(`pymtheg ${command}`));
      if (kind === "non-git") continue;
      for (const path of [
        "shared/architecture.sqlite",
        "rebuildable/runs.sqlite",
        ".orphan.tmp",
      ])
        git(root, "check-ignore", ".pymtheg/" + path);
      assert.equal(
        spawnSync(
          "git",
          ["check-ignore", ".pymtheg/project.json", ".pymtheg/settings.json"],
          { cwd: root },
        ).status,
        1,
      );
    }
  }));

test("after init in a mixed-code repository with legacy data, every entry point works", () =>
  fixture(async (scratch) => {
    const root = join(scratch, "mixed code");
    await mkdir(join(root, "src"), { recursive: true });
    git(root, "init", "--quiet");
    await writeFile(
      join(root, "src/main.go"),
      "package main\nfunc main() {}\n",
    );
    await writeFile(join(root, "src/lib.rs"), "pub fn ready() {}\n");
    await writeFile(join(root, "src/main.ts"), "export function ready() {}\n");
    const old = await legacy(root);
    const before = await tree(root);
    const value = JSON.parse(
      ok(cli(root, "init", ".", "--format", "json")).stdout,
    );
    await commands(root, value.workspace.id, old);
    for (const key of Object.keys(before).filter((key) =>
      old.some((name) => key.startsWith(name)),
    ))
      assert.equal(await readFile(join(root, key), "utf8"), before[key]);
  }));

test("nested folders and monorepo packages open their parent; one that is named, or a nested Git root, is independent", () =>
  fixture(async (root) => {
    const parent = await initializeWorkspace(root, "Monorepo");
    const packageRoot = join(root, "packages/api");
    await mkdir(packageRoot, { recursive: true });
    const result = ok(cli(packageRoot, "init", "."));
    assert.match(result.stdout, /opened Monorepo at /);
    assert.ok(result.stdout.includes(root));
    assert.deepEqual(await readdir(packageRoot), []);
    // The same folder, named from elsewhere, is meant itself: also one that
    // is not there yet.
    for (const name of ["packages/api", "packages/new"]) {
      const named = ok(cli(root, "init", name));
      const at = join(root, name);
      assert.ok(named.stdout.includes(`that of Monorepo at ${root} stays`));
      assert.equal((await findWorkspace(at)).root, at);
      assert.equal(await checkoutTrust(at), "source-only");
    }
    const nested = join(root, "nested-repo");
    await mkdir(nested);
    git(nested, "init", "--quiet");
    const own = JSON.parse(
      ok(cli(nested, "init", ".", "--format", "json")).stdout,
    );
    assert.equal(own.root, nested);
    assert.notEqual(own.workspace.id, parent.workspace.id);
    // Whoever plans in one folder is told which others have a plan, by the way
    // from where they stand: not one that Git ignores, of another checkout, or
    // without a record.
    git(root, "init", "--quiet");
    const plan = (...args) => cli(root, "plan", ...args);
    ok(plan("start", "v1", "--root", "packages/api"));
    ok(plan("add", "R1", "--title", "One", "--root", "packages/api"));
    for (const other of ["apps/shop", "scratch/old", "branches/topic"])
      await cp(
        join(packageRoot, ".pymtheg/design"),
        join(root, other, ".pymtheg/design"),
        { recursive: true },
      );
    await writeFile(join(root, ".gitignore"), "scratch/\n");
    await writeFile(join(root, "branches/topic/.git"), "gitdir: elsewhere\n");
    await mkdir(join(root, "packages/new/.pymtheg/design/versions"));
    const read = "Read one: pymtheg plan status --root apps/shop\n";
    assert.ok(
      plan("status").stderr.endsWith(
        `\nOther plans in this repository: apps/shop, packages/api. ${read}`,
      ),
    );
    assert.ok(
      ok(plan("status", "--root", "packages/api")).stdout.endsWith(
        `\nOther plans in this repository: apps/shop. ${read}`,
      ),
    );
  }));

test("init recovers from interrupted publication steps without changing existing metadata", () =>
  fixture(async (root) => {
    const complete = join(root, "complete");
    await mkdir(complete);
    await initializeWorkspace(complete);
    const marker = await readFile(
      join(complete, ".pymtheg/project.json"),
      "utf8",
    );
    for (const phase of ["directory", "settings", "marker", "ignore"]) {
      const project = join(root, phase);
      await mkdir(join(project, ".pymtheg"), { recursive: true });
      const file =
        phase === "settings"
          ? "settings.json"
          : phase === "marker"
            ? "project.json"
            : phase === "ignore"
              ? ".gitignore"
              : null;
      const text =
        file === "settings.json"
          ? '{"version":1,"scenarios":{},"sources":{"include":["src/**/*.pym"]}}\n'
          : file === "project.json"
            ? marker
            : "shared/\nrebuildable/\n*.tmp\n";
      if (file) await writeFile(join(project, ".pymtheg", file), text);
      await writeFile(
        join(project, ".pymtheg/.project.json.interrupted.tmp"),
        "unpublished partial bytes",
      );
      ok(cli(project, "init", ".", "--format", "json"));
      if (file)
        assert.equal(
          await readFile(join(project, ".pymtheg", file), "utf8"),
          text,
        );
      const before = await tree(project);
      ok(cli(project, "init", "."));
      assert.deepEqual(await tree(project), before);
    }
  }));

test("read-only and invalid metadata errors identify the path and corrective action", () =>
  fixture(async (root) => {
    const readonly = join(root, "readonly");
    await mkdir(readonly);
    await chmod(readonly, 0o555);
    try {
      const result = cli(readonly, "init", ".");
      assert.equal(result.status, 3);
      assert.ok(result.stderr.includes(readonly));
      assert.match(result.stderr, /writable|write permission/);
    } finally {
      await chmod(readonly, 0o700);
    }
    const storage = join(root, "storage", ".pymtheg");
    await mkdir(storage, { recursive: true });
    await chmod(storage, 0o555);
    try {
      const result = cli(join(root, "storage"), "init", ".");
      assert.equal(result.status, 3);
      assert.ok(result.stderr.includes(storage + " is not writable"));
      assert.doesNotMatch(result.stderr, /\.tmp|Cannot read|Error:/);
    } finally {
      await chmod(storage, 0o700);
    }
    const invalid = join(root, "invalid");
    await mkdir(join(invalid, ".pymtheg"), { recursive: true });
    await writeFile(join(invalid, ".pymtheg/settings.json"), "broken JSON");
    const result = cli(invalid, "init", ".");
    assert.equal(result.status, 3);
    assert.ok(result.stderr.includes(invalid));
    assert.match(result.stderr, /Repair invalid metadata/);
    // Planning commands refuse the same metadata, and a marker naming
    // another project, instead of carrying on without them.
    const merged = join(root, "merged");
    await mkdir(merged);
    ok(cli(merged, "init", ".", "--source-only"));
    ok(cli(merged, "link", "requirement", "R1", "--title", "One"));
    const settingsFile = join(merged, ".pymtheg/settings.json"),
      settings = await readFile(settingsFile, "utf8");
    await writeFile(
      settingsFile,
      `<<<<<<< ours\n${settings}=======\n${settings}>>>>>>> theirs\n`,
    );
    for (const args of [
      ["plan", "status"],
      ["link", "requirement", "R2", "--title", "Two"],
    ]) {
      const refused = cli(merged, ...args);
      assert.notEqual(refused.status, 0, args.join(" "));
      assert.match(refused.stderr, /Invalid project settings[^]*Repair/);
    }
    await writeFile(settingsFile, settings);
    const markerFile = join(merged, ".pymtheg/project.json"),
      marker = JSON.parse(await readFile(markerFile, "utf8"));
    await writeFile(
      markerFile,
      JSON.stringify({ ...marker, id: "00000000-0000-4000-8000-000000000000" }),
    );
    const foreign = cli(merged, "plan", "status");
    assert.notEqual(foreign.status, 0);
    assert.match(foreign.stderr, /belongs to project/);
  }));

test("help and no-argument first run direct users to init", () =>
  fixture(async (root) => {
    for (const args of [[], ["--help"]])
      assert.match(
        ok(cli(root, ...args)).stdout,
        /Start here: pymtheg install .*then in a project: pymtheg init/,
      );
  }));

test("name and ownership errors never suggest repairing valid metadata", () =>
  fixture(async (root) => {
    await initializeWorkspace(root, "Original");
    const nested = join(root, "nested");
    await mkdir(nested);
    const before = await tree(root);
    for (const [cwd, name, message] of [
      [
        root,
        "Different",
        "Project is already initialized as “Original”. Its identity and name were preserved.",
      ],
      [root, "   ", "Choose a project name of 1–160 characters"],
      [
        nested,
        "Other",
        `This folder belongs to “Original” at ${root}. For a plan of its own, name it from the folder above: pymtheg init "nested"`,
      ],
    ]) {
      const result = cli(cwd, "init", ".", "--name", name);
      assert.equal(result.status, 3);
      assert.equal(result.stderr.trim(), "pymtheg: " + message);
      assert.doesNotMatch(result.stderr, /repair|Error:|project.json/);
    }
    assert.deepEqual(await tree(root), before);
  }));

test("printed next commands quote shell metacharacters literally", () =>
  fixture(async (scratch) => {
    const root = join(scratch, "project $USER `id` 'quoted'");
    await mkdir(root);
    const output = ok(cli(scratch, "init", root)).stdout;
    const lines = output.split("\n").map((line) => line.trim());
    // `npx pymtheg` when Pymtheg is not installed on PATH.
    const studio = lines.find((line) => /^(npx )?pymtheg studio /.test(line));
    const mcp = lines.find((line) => /&& (npx )?pymtheg mcp\)$/.test(line));
    assert.ok(studio);
    assert.ok(mcp);
    // Check the shell's argument and working directory without launching either server.
    for (const command of [
      studio.replace(/(npx )?pymtheg studio/, "printf '%s'"),
      mcp.replace(/(npx )?pymtheg mcp/, "printf '%s' \"$PWD\""),
    ]) {
      const parsed = spawnSync("sh", ["-c", command], {
        cwd: scratch,
        encoding: "utf8",
      });
      assert.equal(parsed.status, 0, parsed.stderr);
      assert.equal(parsed.stdout, root);
    }
    assert.match(ok(cli(root, "init", ".")).stdout, /^\s+(npx )?pymtheg mcp$/m);
  }));
