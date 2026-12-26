// SPDX-License-Identifier: MIT
// The build of what the tests run (`npm test`, CI): package.json's
// `build:outputs`, with TypeScript compiling incrementally from an earlier
// build (dist/ and .tsbuildinfo; CI restores them from its cache).
//
//   node scripts/test/quick-build.ts
//
// An incremental compile re-emits only what changed, and keeps the output of
// a source that is gone: those files are removed, so dist/ holds exactly what
// a clean build writes. Without an earlier build of its own there, this is a
// clean build.
import { spawn } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { delimiter, join } from "node:path";

const INFO = ".tsbuildinfo";

/** What tsc wrote to dist/, each file with its source. */
function outputs(dist = "dist", src = "src") {
  const found: { path: string; source: string }[] = [];
  for (const entry of readdirSync(dist, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const base = /^(.*)\.(?:js|js\.map|d\.ts|d\.ts\.map)$/.exec(path)?.[1];
    if (base === undefined) continue;
    found.push({
      path,
      source: join(src, base.slice(dist.length + 1) + ".ts"),
    });
  }
  return found;
}

/** Whether dist/ is as the compile that wrote the build info left it. Another
 * build (`npm run build`, tsc by hand) writes there without telling it, and
 * tsc would then keep that build's files. */
function isOurs() {
  if (!existsSync("dist") || !existsSync(INFO)) return false;
  const { mtimeMs } = statSync(INFO);
  return outputs().every(({ path }) => statSync(path).mtimeMs <= mtimeMs);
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
  if (!isOurs()) rmSync(INFO, { force: true });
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
      for (const { path, source } of outputs())
        if (!existsSync(source)) rmSync(path, { force: true });
      const now = new Date();
      utimesSync(INFO, now, now);
      await run(hashes!);
    })(),
  ]);
}
