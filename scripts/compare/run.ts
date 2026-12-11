#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// SW-2 comparison harness: run Pymtheg and other code-graph tools on the same
// pinned public repositories and diff what each finds. Run it on the dev
// server, never on a workstation:
//
//   pymtheg-dev --name sw2 -- node --max-old-space-size=32768 scripts/compare/run.ts \
//     --repos scripts/compare/pilot-repos.json --out "$PYM_SCRATCH/compare" \
//     --tools-dir "$PYM_SCRATCH/tools" --jobs 6
//
// An entry may also carry `exclude`: repository-relative paths removed from
// each tool's copy before it runs (for example vendored trees), reported in
// the results. The clone itself is never changed.
//
// Options:
//   --repos FILE        repository list, the `sweep/repos.json` format:
//                       [{ id, language, url, commit (full SHA), category, why }]
//                       (default sweep/repos.json)
//   --out DIR           results (default $PYM_SCRATCH/compare, else ./compare-out)
//   --work DIR          clones and per-tool copies (default OUT/work)
//   --tools LIST        comma list, in report order (default pymtheg,codegraph,graphify)
//   --tools-dir DIR     where the tools are installed (see README.md); each tool's
//                       binary can also be given with --bin-<tool> PATH
//   --only IDS          comma list of repository ids
//   --jobs N            tool runs at once (default 4, at most 12)
//   --timeout SECONDS   safety limit per tool run (default 1800). Hitting it is
//                       reported as `timeout`; timings are observations only.
//   --force             rerun tools that already have a result
//   --keep              keep each tool's working copy after it ran
//   --renormalise       rebuild normalised output and diffs from copies kept
//                       by an earlier --keep run, without running any tool
//   --seed N --sample N fixed-seed sample size per diff bucket (default 1, 25)
//   --no-isolate        run the tools with network. By default they run without
//                       network (`unshare -rn`), and the run stops if that is
//                       not possible on this machine.
//   --node-heap MB      raise the V8 heap limit of the Node-based tools (Pymtheg,
//                       CodeGraph) through NODE_OPTIONS; off by default, so the
//                       default run measures what a user gets. Recorded in results.
//
// Safety: repositories are untrusted. They are fetched shallow at the pinned
// commit with hooks off and no submodules or LFS, then only read by the
// tools. Nothing here runs a repository's install scripts, builds or tests.
// Each tool runs in its own copy of the checkout, with a scratch HOME, an
// environment holding no API keys and no network (`unshare -rn`; the run stops
// if that cannot be arranged, unless --no-isolate is given).
//
// Resumable: a repository is fetched once, a tool's result is kept once
// written, and the diff is rebuilt from kept results. A failing tool or
// repository is recorded and the run continues. A tool run that crashed or
// timed out is reported but left out of that repository's diff, since its
// partial output would show as misses.
import "../isolated-home.mjs";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeReport } from "./lib/report.ts";
import { loadRepos, parseArgs } from "./run-args.ts";
import {
  Pool,
  isolationMismatches,
  log,
  requireIsolation,
  writeJson,
} from "./run-process.ts";
import { runRepo } from "./run-tool.ts";
import type { UsageError } from "./run-args.ts";

export { loadRepos } from "./run-args.ts";
export {
  isolationMismatches,
  probeIsolation,
  requireIsolation,
  sameIsolation,
} from "./run-process.ts";

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const { ok: repos, bad } = loadRepos(readFileSync(o.repos, "utf8"));
  const selected = o.only ? repos.filter((r) => o.only!.includes(r.id)) : repos;
  o.isolate = await requireIsolation(o.isolate);
  if (o.renormalise) {
    const stale = isolationMismatches(o.out, selected, o.tools, o.isolate);
    if (stale.length)
      throw new Error(
        `--renormalise cannot mix network modes: ${stale.join(", ")} recorded isolated: ${!o.isolate}. Rerun those tools, or match --no-isolate to how they ran.`,
      );
  }
  mkdirSync(o.out, { recursive: true });
  writeJson(join(o.out, "run.json"), {
    repos: o.repos,
    tools: o.tools,
    isolated: o.isolate,
    timeoutSeconds: o.timeout,
    seed: o.seed,
    sample: o.sample,
    invalidEntries: bad,
  });
  const pool = new Pool(o.jobs);
  await Promise.all(
    selected.map((r) =>
      runRepo(r, o, pool).catch((e: unknown) =>
        log(`${r.id}: harness error ${(e as Error)?.message ?? (e as string)}`),
      ),
    ),
  );
  writeReport(o.out, selected, o.tools);
  log(
    `done: ${selected.length} repositories; report in ${join(o.out, "summary.md")}`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((e: UsageError) => {
    process.stderr.write(`${e.usage ? "usage: " : ""}${e.message}\n`);
    process.exit(e.usage ? 64 : 1);
  });
}
