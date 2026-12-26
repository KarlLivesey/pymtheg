// SPDX-License-Identifier: MIT
// The build of what the tests run (`npm test`, CI): package.json's
// `build:outputs`, with TypeScript compiling incrementally from an earlier
// build (dist/ and .tsbuildinfo; CI restores them from its cache).
//
//   node scripts/test/quick-build.ts
//
// An incremental compile re-emits only what changed, and keeps the output of
// a source that is gone: those files are removed, so dist/ holds exactly what
// a clean build writes. Without a cached build this is a clean build.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";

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

const env = {
  ...process.env,
  PATH: `node_modules/.bin${delimiter}${process.env.PATH}`,
};
const run = (command: string) =>
  new Promise<void>((done, failed) => {
    spawn(command, { shell: true, stdio: "inherit", env })
      .once("error", failed)
      .once("exit", (code) =>
        code === 0 ? done() : failed(Error(`Failed: ${command}`)),
      );
  });

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  // A build-info file whose outputs are missing would make tsc emit nothing.
  if (!existsSync("dist")) rmSync(INFO, { force: true });
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const [schema, compile, hashes, page] =
    scripts["build:outputs"]!.split(" && ");
  await run(schema!);
  // Studio's page is made from the sources, not from what tsc writes.
  await Promise.all([
    run(page!),
    (async () => {
      await run(`${compile} --incremental --tsBuildInfoFile ${INFO}`);
      for (const path of staleOutputs()) rmSync(path, { force: true });
      await run(hashes!);
    })(),
  ]);
}
