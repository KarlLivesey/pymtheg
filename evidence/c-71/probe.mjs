// SPDX-License-Identifier: MIT
// Reproducer for C-71: check out one pinned repository, run the sweep's
// installed-mode preparation (scripts/sweep/install.mjs) exactly as run.mjs
// does, and print the outcome with the missing-package list.
//
//   node evidence/c-71/probe.mjs <manifest> <repo id> <scratch>
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitEnvironment } from "../../scripts/sweep/run.mjs";
import { installation, installerCommand, missingPackages } from "../../scripts/sweep/install.mjs";

const run = promisify(execFile);
const [manifest, id, scratch] = process.argv.slice(2);
const repo = JSON.parse(await readFile(manifest, "utf8")).find((entry) => entry.id === id);
const root = join(scratch, "probe", ...id.split("/"), repo.commit);
await mkdir(root, { recursive: true });
const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", ...args],
  { cwd: root, env: gitEnvironment, maxBuffer: 1 << 26 });
await git("init", "--template=", "--quiet");
await git("fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", repo.url, repo.commit);
await git("checkout", "--quiet", "--detach", "FETCH_HEAD");
const setup = await installation(root, scratch);
const report = { id, commit: repo.commit, setup: { ...setup, env: undefined } };
if (!setup.status) {
  const command = await installerCommand(setup, scratch);
  const argv = [...(setup.prefix ?? []), ...setup.args];
  const started = Date.now();
  const result = await run(command, argv, { cwd: root, env: setup.env, maxBuffer: 1 << 28 })
    .then((value) => ({ code: 0, ...value }), (error) => error);
  report.exitCode = result.code;
  report.seconds = (Date.now() - started) / 1000;
  await writeFile(join(scratch, `${id.replace("/", "__")}.install.out`), result.stdout ?? "");
  await writeFile(join(scratch, `${id.replace("/", "__")}.install.err`), result.stderr ?? "");
  report.stderrTail = String(result.stderr ?? "").split("\n").slice(-25).join("\n");
  if (result.code === 0) {
    const missing = await missingPackages(root);
    report.missingCount = missing.length;
    report.missing = missing.slice(0, 60);
  }
}
console.log(JSON.stringify(report, null, 2));
