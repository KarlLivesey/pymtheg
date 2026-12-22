// SPDX-License-Identifier: MIT
// Installer smoke run for the platform it runs on (CI: macOS and Windows):
// builds two standalone bundles of this tree for this platform, serves them
// as a local file:// release, and runs install.sh (install.ps1 on Windows)
// through a fresh install, --version, init, an index beside an earlier
// release's graph that a program has open, a reinstall that reuses the
// release, an upgrade while a process runs the old version, uninstall
// refused while it runs and then --force, and two installs at once.
//
//   npm run build && node scripts/release/installer-smoke.ts [--work DIR]
import assert from "node:assert/strict";
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
} from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { freemem, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as pause } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../..");
const windows = process.platform === "win32";
const target = windows
  ? "win-x64"
  : `${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const { values } = parseArgs({ options: { work: { type: "string" } } });
const work = resolve(values.work ?? mkdtempSync(join(tmpdir(), "pym-smoke-")));
const A = "90.0.1",
  B = "90.0.2";
/** Where an install lives: the install and bin folders it is given. */
type Dirs = { PYMTHEG_INSTALL_DIR: string; PYMTHEG_BIN_DIR: string };
/** A command ready to run: through spawnSync (`sync`) or spawn (`started`). */
type Command = {
  command: string;
  args: string[];
  options: { env: NodeJS.ProcessEnv; shell: boolean };
};
const step = (name: string) => console.log(`\n== ${name}`);

/** Runs a command to completion, echoing its output; `options.env`, when
 * given, is the whole environment. */
function run(
  command: string,
  args: string[],
  options: SpawnSyncOptions = {},
): { status: number | null; out: string } {
  const r = spawnSync(command, args, {
    encoding: "utf8",
    ...options,
  }) as SpawnSyncReturns<string>;
  if (r.error) throw r.error;
  process.stdout.write(r.stdout ?? "");
  process.stderr.write(r.stderr ?? "");
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}
const npm = (args: string[], cwd: string) =>
  windows
    ? run("npm.cmd " + args.map((a) => `"${a}"`).join(" "), [], {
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
      join(root, "scripts/release/bundle.ts"),
      "--pack",
      join(pack, `pymtheg-${version}.tgz`),
      "--out",
      join(release, `v${version}`),
      "--targets",
      target,
      "--cache",
      join(work, "node-cache"),
    ]);
    assert.equal(bundled.status, 0, "bundle.ts failed");
  }
} finally {
  writeFileSync(manifest, original);
}
writeFileSync(join(release, "latest"), `v${A}\n`);

// 2. The installer and the installed launcher, for this platform.
const home = join(work, "home");
const dirs = (name: string): Dirs => ({
  PYMTHEG_INSTALL_DIR: join(home, name, "install"),
  PYMTHEG_BIN_DIR: join(home, name, "bin"),
});
const base = {
  PYMTHEG_DOWNLOAD_BASE: pathToFileURL(release).href,
  ...dirs("main"),
};
const installer = (env: Record<string, string>, ...args: string[]) =>
  windows
    ? spawnArgs(
        join(
          process.env.SystemRoot!,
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
const launcher = (env: Dirs & Record<string, string>, ...args: string[]) =>
  windows
    ? spawnArgs(join(env.PYMTHEG_BIN_DIR, "pymtheg.cmd"), args, env, true)
    : spawnArgs(join(env.PYMTHEG_BIN_DIR, "pymtheg"), args, env);
function spawnArgs(
  command: string,
  args: string[],
  env: Record<string, string>,
  shell = false,
): Command {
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
const sync = (c: Command) => run(c.command, c.args, c.options);
const started = (c: Command) =>
  spawn(c.command, c.args, { ...c.options, stdio: "pipe" });
const ended = (child: ChildProcess) =>
  new Promise<number | null>((done) =>
    child.once("exit", (code) => done(code)),
  );
const versions = (env: Dirs) =>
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

step("the native TypeScript compiler answers, and ends with its process");
const installedA = join(base.PYMTHEG_INSTALL_DIR, "versions", `v${A}`);
// The install's own once users get the program, until then this checkout's.
const shipped = Object.hasOwn(
  JSON.parse(original) as object,
  "optionalDependencies",
);
const module = pathToFileURL(
  join(
    shipped ? join(installedA, "app") : root,
    "dist/graph/languages/typescript/compiler-process.js",
  ),
).href;
const node = shipped
  ? join(installedA, windows ? "node/node.exe" : "node/bin/node")
  : process.execPath;
const { usableMemory } = (await import(
  pathToFileURL(join(root, "dist/graph/usable-memory.js")).href
)) as { usableMemory: () => number };
console.log(
  `memory: ${totalmem()} in all, ${freemem()} free, ${usableMemory()} usable`,
);
r = run(node, [
  "--input-type=module",
  "-e",
  `const { startCompiler } = await import(${JSON.stringify(module)});
const started = startCompiler();
if (!started)
  throw Error("No compiler process; " + (startCompiler(1024) ? "with 1 GB there is one" : "none with 1 GB either"));
const { api, fileSystem, pid } = started;
const { createdPrograms: [program] } = api.createSnapshot({
  fileSystem: fileSystem([["/a.ts", "export const a = [1].map(String);"]]),
  createPrograms: [{ rootFiles: ["/a.ts"], compilerOptions: { strict: true } }],
}).operation;
const { name } = program.getSourceFile("/a.ts").statements[0].declarationList.declarations[0];
const { checker } = program.getProject();
(await import("node:fs")).writeSync(1, checker.typeToString(checker.getTypeAtLocation(name)) + " " + pid);
// Busy for ever, as far as anyone can tell, when its process is killed.
if (process.platform !== "win32") process.kill(pid, "SIGSTOP");
process.kill(process.pid, "SIGKILL");`,
]);
const [type, compiler] = r.out.split(" ");
assert.equal(type, "string[]");
for (let alive = true; alive; await pause(10))
  try {
    process.kill(Number(compiler), 0);
  } catch {
    alive = false;
  }

step("init in a temporary project");
const project = join(work, "project");
mkdirSync(project);
r = sync(launcher(base, "init", project, "--source-only"));
assert.equal(r.status, 0, "init failed");
assert.ok(existsSync(join(project, ".pymtheg", "project.json")));

step("refresh a folder from a shared checkout");
const docs = join("specs", "docs");
mkdirSync(join(project, docs), { recursive: true });
writeFileSync(join(project, docs, "design.md"), "# Design\n");
const refresh = (at: string) => {
  const result = sync(
    launcher(base, "import-architecture", join(at, docs), "--into", at),
  );
  assert.equal(result.status, 0, "folder import failed");
  return JSON.parse(result.out) as {
    source: { id: string };
    unchanged: boolean;
  };
};
const originalId = refresh(project).source.id;
assert.match(originalId, /^folder:[0-9a-f-]{36}$/);
const copy = join(work, "checkout");
for (const path of [docs, ".pymtheg/project.json", ".pymtheg/design"])
  cpSync(join(project, path), join(copy, path), { recursive: true });
const refreshed = refresh(copy);
assert.equal(refreshed.source.id, originalId);
assert.equal(refreshed.unchanged, true);

step("index beside a program that has an earlier release's graph open");
const code = join(work, "code");
const stored = join(code, ".pymtheg", "rebuildable");
const earlier = join(stored, "graph.sqlite");
mkdirSync(stored, { recursive: true });
assert.equal(sync(launcher(base, "init", code, "--source-only")).status, 0);
const source = join(code, "a.ts");
writeFileSync(source, "export function one() {}\none();\n");
const program = new DatabaseSync(earlier);
program.exec("CREATE TABLE graph_meta(key TEXT)");
// Two at once: each finishes, or gives way to the other and then finds it.
const index = () =>
  ended(started(launcher(base, "graph", "index", "--root", code)));
assert.deepEqual(await Promise.all([index(), index()]), [0, 0]);
r = sync(
  launcher(base, "graph", "callers", "one", "--root", code, "--no-sync"),
);
assert.equal(r.status, 0, "the index has no complete answer");
// Windows removes no file a program has open: a later index does.
assert.equal(existsSync(earlier), windows);
program.close();
writeFileSync(source, "export function one() {}\none();\none();\n");
assert.equal(await index(), 0);
assert.deepEqual(
  readdirSync(stored).filter((name) => name.startsWith("graph.sqlite")),
  [],
);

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
