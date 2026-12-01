// SPDX-License-Identifier: MIT
// Summarizes the C-85 exact-pin runs written by run-pin.sh: for each build
// (head, main) and mode (source-only, installed), the attempt's outcome, wall
// time and peak memory, and from the stored cold and warm CLI responses the
// index scope (files indexed, unchanged), link counts, failed files, the
// encoding failures and the TypeScript analysis path. Prints public JSON only:
// no machine paths.
//
//   node evidence/c-85/summarize.mjs <scratch> > summary.json
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const scratch = process.argv[2];
const ENCODING = "Unsupported source encoding: expected valid UTF-8";
const builds = Object.fromEntries(readFileSync(join(scratch, "builds.txt"), "utf8").trim().split("\n")
  .map((line) => line.split(" ")));
const response = (path) => {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};
const index = (body) => {
  if (!body) return null;
  const report = body.sync?.report ?? body.report ?? {};
  return {
    status: body.status, exitCode: body.exitCode,
    counts: body.counts && { files: body.counts.files, symbols: body.counts.symbols, links: body.counts.links },
    indexed: report.indexed, unchanged: report.unchanged, removed: report.removed,
    failedCount: report.failedCount ?? report.failed?.length,
    encodingFailures: (report.errors ?? []).filter(({ message }) => message === ENCODING).map(({ path }) => path).sort(),
    otherErrors: (report.errors ?? []).filter(({ message }) => message !== ENCODING).length,
    analysisErrors: report.analysisErrors?.length, resolutionErrors: report.resolutionErrors?.length,
    analysisPaths: report.analysisPaths,
  };
};
const runs = [];
for (const name of ["head", "main"])
  for (const mode of ["source", "installed"]) {
    const directory = join(scratch, `run-${name}-${mode}`);
    const results = response(join(directory, "results.json"));
    const record = results?.repos?.[0];
    if (!record) {
      runs.push({ build: name, mode, missing: true });
      continue;
    }
    const attempt = join(directory, record.attempt);
    runs.push({
      build: name, buildSha256: builds[name], mode, id: record.id, commit: record.commit,
      outcome: record.outcome, wallSeconds: record.wallSeconds, peakRssKiB: record.peakRssKiB,
      limitSeconds: record.limitSeconds,
      install: record.install && { status: record.install.status, manager: record.install.manager, version: record.install.version },
      failure: record.failure && { stage: record.failure.stage, lastProgress: record.failure.lastProgress, message: record.failure.message },
      cold: record.cold && { wallSeconds: record.cold.wallSeconds, peakRssKiB: record.cold.peakRssKiB, exitCode: record.cold.exitCode },
      warm: record.warm && { wallSeconds: record.warm.wallSeconds, peakRssKiB: record.warm.peakRssKiB, exitCode: record.warm.exitCode },
      coldIndex: index(response(join(attempt, "cold.out"))),
      warmIndex: index(response(join(attempt, "warm.out"))),
    });
  }
console.log(JSON.stringify({ node: process.version, runs }, null, 2));
