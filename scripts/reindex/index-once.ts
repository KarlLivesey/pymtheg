// SPDX-License-Identifier: MIT
// One `graph index` in a fresh process, exactly as the CLI runs it (same
// entry point, an abort signal, progress on), recording the C-22 work
// counters, per-stage times, CPU time and peak memory.
//   node scripts/reindex/index-once.ts <dist dir> <project root> <out.json>
import "../isolated-home.mjs";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, root, out] = process.argv.slice(2);
if (!dist || !root || !out)
  throw Error("usage: index-once.ts <dist> <root> <out.json>");
type Stage = { wallMs: number; cpuMs: number; calls: number };
type IndexReport = {
  discovered: number;
  claimed: number;
  indexed: number;
  unchanged: number;
  removed: number;
  symbols: number;
  links: number;
  unresolved: number;
  ambiguous: number;
  library: number;
  failedCount: number;
  errors: unknown[];
  analysisErrors: unknown;
  resolutionErrors: unknown;
};
const load = <T>(path: string) =>
  import(pathToFileURL(resolve(dist, path)).href) as Promise<T>;
const totalCpu = process.cpuUsage();
const { executeGraph } = await load<{
  executeGraph: (
    request: { command: string; root: string },
    options: { signal: AbortSignal; progress: () => void },
  ) => Promise<{ sync: { complete: boolean; report?: IndexReport } }>;
}>("graph/commands.js");
const work = await load<{
  resetGraphWork: () => void;
  graphWork: {
    counts: Record<string, number>;
    stages: Record<string, Stage>;
  };
}>("graph/work.js").catch(() => undefined);
work?.resetGraphWork();
const cpu = process.cpuUsage();
const wall = performance.now();
const response = await executeGraph(
  { command: "index", root },
  { signal: new AbortController().signal, progress: () => {} },
);
const wallMs = performance.now() - wall;
const used = process.cpuUsage(cpu);
const report = response.sync.report;
writeFileSync(
  out,
  JSON.stringify(
    {
      wallMs: Math.round(wallMs),
      cpuMs: Math.round((used.user + used.system) / 1000),
      moduleLoadCpuMs: Math.round(
        (cpu.user + cpu.system - totalCpu.user - totalCpu.system) / 1000,
      ),
      startupCpuMs: Math.round((totalCpu.user + totalCpu.system) / 1000),
      // Peak resident set of this process, in KiB.
      maxRssKiB: process.resourceUsage().maxRSS,
      complete: response.sync.complete,
      report: report && {
        discovered: report.discovered,
        claimed: report.claimed,
        indexed: report.indexed,
        unchanged: report.unchanged,
        removed: report.removed,
        symbols: report.symbols,
        links: report.links,
        unresolved: report.unresolved,
        ambiguous: report.ambiguous,
        library: report.library,
        failedCount: report.failedCount,
        errors: report.errors.length,
        analysisErrors: report.analysisErrors,
        resolutionErrors: report.resolutionErrors,
      },
      counts: work ? { ...work.graphWork.counts } : null,
      typescript: {
        ...(
          await load<{ statistics: Record<string, unknown> }>(
            "graph/languages/typescript/index.js",
          )
        ).statistics,
      },
      stages: work
        ? Object.fromEntries(
            Object.entries(work.graphWork.stages).map(([name, time]) => [
              name,
              {
                wallMs: Math.round(time.wallMs),
                cpuMs: Math.round(time.cpuMs),
                calls: time.calls,
              },
            ]),
          )
        : null,
    },
    null,
    1,
  ),
);
