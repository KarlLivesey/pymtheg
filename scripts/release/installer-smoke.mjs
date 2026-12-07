// SPDX-License-Identifier: MIT
// Installer smoke run for the platform it runs on (CI: macOS and Windows):
// builds two standalone bundles of this tree for this platform, serves them
// as a local file:// release, and runs install.sh (install.ps1 on Windows)
// through a fresh install, --version, init, a reinstall that reuses the
// release, an upgrade while a process runs the old version, uninstall
// refused while it runs and then --force, and two installs at once.
//
//   npm run build && node scripts/release/installer-smoke.mjs [--work DIR]
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(import.meta.dirname, "../..");
const windows = process.platform === "win32";
const target = windows
  ? "win-x64"
  : `${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const { values } = parseArgs({ options: { work: { type: "string" } } });
const work = resolve(values.work ?? mkdtempSync(join(tmpdir(), "pym-smoke-")));
const A = "90.0.1",
  B = "90.0.2";
const step = (name) => console.log(`\n== ${name}`);

/** Runs a command to completion, echoing its output. */
function run(command, args, options = {}) {
  const r = spawnSync(command, args, {
    encoding: "utf8",
    ...options,
    env: { ...process.env, ...options.env },
  });
  if (r.error) throw r.error;
  process.stdout.write(r.stdout ?? "");
  process.stderr.write(r.stderr ?? "");
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}
const npm = (args, cwd) =>
  windows
    ? run(["npm.cmd", ...args].map((a) => `"${a}"`).join(" "), [], {
        cwd,
        shell: true,
      })
    : run("npm", args, { cwd });

// 1. Two bundles of this tree, as releases vA and vB in a local folder.
step(`bundles ${A} and ${B} for ${target}`);
const release = join(work, "release");
const manifest = join(root, "package.json");
const original = readFileSync(manifest, "utf8");
try {
  for (const version of [A, B]) {
    writeFileSync(
      manifest,
      JSON.stringify({ ...JSON.parse(original), version }, null, 2) + "\n",
    );
    const pack = join(work, "pack", version);
    mkdirSync(pack, { recursive: true });
    assert.equal(
      npm(["pack", "--ignore-scripts", "--pack-destination", pack], root)
        .status,
      0,
    );
    const bundled = run(process.execPath, [
      join(root, "scripts/release/bundle.mjs"),
      "--pack",
      join(pack, `pymtheg-${version}.tgz`),
      "--out",
      join(release, `v${version}`),
      "--targets",
      target,
      "--cache",
      join(work, "node-cache"),
    ]);
    assert.equal(bundled.status, 0, "bundle.mjs failed");
  }
} finally {
  writeFileSync(manifest, original);
}
writeFileSync(join(release, "latest"), `v${A}\n`);

// 2. The installer and the installed launcher, for this platform.
const home = join(work, "home");
const dirs = (name) => ({
  PYMTHEG_INSTALL_DIR: join(home, name, "install"),
  PYMTHEG_BIN_DIR: join(home, name, "bin"),
});
const base = {
  PYMTHEG_DOWNLOAD_BASE: pathToFileURL(release).href,
  ...dirs("main"),
};
const installer = (env, ...args) =>
  windows
    ? spawnArgs(
        join(
          process.env.SystemRoot,
          "System32/WindowsPowerShell/v1.0/powershell.exe",
        ),
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          join(root, "install.ps1"),
          ...args,
        ],
        env,
      )
    : spawnArgs("/bin/sh", [join(root, "install.sh"), ...args], env);
const launcher = (env, ...args) =>
  windows
    ? spawnArgs(join(env.PYMTHEG_BIN_DIR, "pymtheg.cmd"), args, env, true)
    : spawnArgs(join(env.PYMTHEG_BIN_DIR, "pymtheg"), args, env);
function spawnArgs(command, args, env, shell = false) {
  const inherited = { ...process.env };
  // As `pymtheg upgrade` does: Windows PowerShell sets its own module path.
  for (const name of Object.keys(inherited))
    if (name.toUpperCase() === "PSMODULEPATH") delete inherited[name];
  return {
    // A .cmd runs only through a shell: one command line, quoted.
    command: shell
      ? [command, ...args].map((a) => `"${a}"`).join(" ")
      : command,
    args: shell ? [] : args,
    options: { env: { ...inherited, HOME: home, ...env }, shell },
  };
}
const sync = (c) => run(c.command, c.args, c.options);
const started = (c) =>
  spawn(c.command, c.args, { ...c.options, stdio: "pipe" });
const ended = (child) =>
  new Promise((done) => child.once("exit", (code) => done(code)));
const versions = (env) =>
  readdirSync(join(env.PYMTHEG_INSTALL_DIR, "versions"))
    .filter((v) => !v.startsWith("."))
    .sort();

step("fresh install");
let r = sync(installer({ ...base, PYMTHEG_VERSION: `v${A}` }));
assert.equal(r.status, 0, "fresh install failed");
step("--version");
r = sync(launcher(base, "--version"));
assert.equal(r.status, 0);
assert.match(r.out, new RegExp(A.replaceAll(".", "\\.")));

step("init in a temporary project");
const project = join(work, "project");
mkdirSync(project);
r = sync(launcher(base, "init", project, "--source-only"));
assert.equal(r.status, 0, "init failed");
assert.ok(existsSync(join(project, ".pymtheg", "project.json")));

step("reinstall of the same release reuses it");
r = sync(installer({ ...base, PYMTHEG_VERSION: `v${A}` }));
assert.equal(r.status, 0);
assert.match(r.out, /Reusing/);

step("upgrade while a process runs the old version");
// An MCP server on the old version; it runs while its stdin is open.
const live = started(launcher(base, "mcp", project));
live.stdout.resume();
live.stderr.resume();
const liveExit = ended(live);
r = sync(launcher({ ...base, PYMTHEG_VERSION: `v${B}` }, "upgrade"));
assert.equal(r.status, 0, "upgrade failed");
r = sync(launcher(base, "--version"));
assert.match(r.out, new RegExp(B.replaceAll(".", "\\.")));
assert.deepEqual(
  versions(base),
  [`v${A}`, `v${B}`],
  "the old version was not kept",
);
assert.equal(live.exitCode, null, "the old version's process stopped");

step("uninstall is refused while the process runs, then --force");
r = sync(installer(base, windows ? "-Uninstall" : "--uninstall"));
assert.notEqual(r.status, 0, "uninstall was not refused");
assert.deepEqual(versions(base), [`v${A}`, `v${B}`]);
r = sync(
  installer(
    base,
    ...(windows ? ["-Uninstall", "-Force"] : ["--uninstall", "--force"]),
  ),
);
assert.equal(r.status, 0, "uninstall --force failed");
live.stdin.end();
await liveExit;
assert.ok(!existsSync(base.PYMTHEG_INSTALL_DIR), "the install folder is left");

step("two installs at once");
const race = { ...base, ...dirs("race"), PYMTHEG_VERSION: `v${B}` };
const both = await Promise.all(
  [1, 2].map((n) => {
    const child = started(installer(race));
    child.stdout.on("data", (d) => process.stdout.write(`[${n}] ${d}`));
    child.stderr.on("data", (d) => process.stderr.write(`[${n}] ${d}`));
    return ended(child);
  }),
);
assert.deepEqual(both, [0, 0]);
assert.deepEqual(versions(race), [`v${B}`]);
r = sync(launcher(race, "--version"));
assert.match(r.out, new RegExp(B.replaceAll(".", "\\.")));

rmSync(work, { recursive: true, force: true });
console.log("\nInstaller smoke run passed.");
