// SPDX-License-Identifier: MIT
// CI's build of what the tests run: package.json's `build:outputs`, with
// TypeScript compiling incrementally from a cached earlier build
// (dist/ and .tsbuildinfo, restored by the workflow).
//
//   node scripts/test/ci-build.ts
//
// An incremental compile re-emits only what changed, and keeps the output of
// a source that is gone: those files are removed, so dist/ holds exactly what
// a clean build writes. Without a cached build this is a clean build.
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const INFO = ".tsbuildinfo";

/** Compiled files in dist/ whose TypeScript source no longer exists. */
export function staleOutputs(dist = "dist", src = "src"): string[] {
  if (!existsSync(dist)) return [];
  const stale: string[] = [];
  for (const entry of readdirSync(dist, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const base = /^(.*)\.(?:js|js\.map|d\.ts|d\.ts\.map)$/.exec(path)?.[1];
    if (base === undefined) continue;
    const source = join(src, base.slice(dist.length + 1) + ".ts");
    if (!existsSync(source)) stale.push(path);
  }
  return stale;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  // A build-info file whose outputs are missing would make tsc emit nothing.
  if (!existsSync("dist")) rmSync(INFO, { force: true });
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const steps = scripts["build:outputs"]!.split(" && ");
  for (const step of steps) {
    const incremental = step.endsWith("/bin/tsc");
    execSync(
      incremental ? `${step} --incremental --tsBuildInfoFile ${INFO}` : step,
      {
        stdio: "inherit",
        env: { ...process.env, PATH: `node_modules/.bin:${process.env.PATH}` },
      },
    );
    if (incremental)
      for (const path of staleOutputs()) rmSync(path, { force: true });
  }
}
