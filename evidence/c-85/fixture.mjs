// SPDX-License-Identifier: MIT
// C-85 reproducer: a small TypeScript project indexed twice by the built CLI,
// optionally with one claimed .ts file holding the single byte 0xff, or one
// with an ordinary syntax error. Prints each index's exit code, link count,
// failed files and TypeScript analysis path notes.
//
//   node evidence/c-85/fixture.mjs <new directory> [--invalid] [--syntax]
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [directory, ...flags] = process.argv.slice(2);
const root = resolve(directory);
const cli = fileURLToPath(new URL("../../dist/cli/main.js", import.meta.url));
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }));
writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }));
writeFileSync(join(root, "src/a.ts"), "export function helper(): number {\n  return 1;\n}\n");
writeFileSync(join(root, "src/b.ts"), 'import { helper } from "./a";\nexport const value = helper();\n');
if (flags.includes("--invalid")) writeFileSync(join(root, "src/bad.ts"), Buffer.from([0xff]));
if (flags.includes("--syntax")) writeFileSync(join(root, "src/broken.ts"), "export const = ;\n");
const env = { ...process.env };
delete env.NODE_OPTIONS;
execFileSync(process.execPath, [cli, "init", root, "--name", "fixture", "--format", "json"], { env, stdio: "ignore" });
for (const label of ["cold", "warm"]) {
  const run = spawnSync(process.execPath, [cli, "graph", "index", "--root", root, "--json"], { env, encoding: "utf8" });
  let body;
  try {
    body = JSON.parse(run.stdout);
  } catch {
    console.log(JSON.stringify({ label, exit: run.status, stdout: run.stdout.slice(0, 400), stderr: run.stderr.slice(-400) }));
    continue;
  }
  const report = body.sync?.report ?? body.report ?? {};
  console.log(JSON.stringify({
    label, exit: run.status, links: body.counts?.links, failed: report.failed,
    unchanged: report.unchanged, indexed: report.indexed, paths: report.analysisPaths,
    analysisErrors: report.analysisErrors, resolutionErrors: report.resolutionErrors, errors: report.errors,
  }));
}
