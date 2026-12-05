// SPDX-License-Identifier: MIT
// Usage: node evidence/rank-go/report.mjs scan.json rank-go.json > tables.md
// Ranks scan.mjs buckets per mode: links, share of all Go links, and the
// Level 2 coverage reached if the buckets were fixed in order.
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
const scan = JSON.parse(readFileSync(input, "utf8"));
const pct = (n, d) => `${(100 * n / d).toFixed(2)}%`;
const num = (n) => n.toLocaleString("en-US");
const summary = { build: scan.build, modes: {} };
const lines = [];

for (const mode of ["source", "toolchain"]) {
  const { pins, buckets } = scan[mode];
  const finished = pins.filter(({ outcome }) => outcome === "finished");
  const links = finished.reduce((sum, pin) => sum + pin.links, 0);
  const covered = finished.reduce((sum, pin) => sum + pin.level2 + pin.moduleLinks, 0);
  let cumulative = covered;
  const ranked = buckets.map((bucket, index) => {
    cumulative += bucket.links;
    return { rank: index + 1, id: bucket.id, feature: bucket.feature, links: bucket.links, shareOfAllLinks: bucket.links / links,
      coverageIfFixedInOrder: cumulative / links, candidateSets: bucket.candidateSets, knownCandidateSets: bucket.knownCandidateSets, vendored: bucket.vendored ?? 0,
      pins: Object.keys(bucket.pins).length, outcomes: bucket.outcomes, samples: bucket.samples };
  });
  const known = buckets.reduce((sum, bucket) => sum + bucket.knownCandidateSets, 0);
  const candidateSets = buckets.reduce((sum, bucket) => sum + bucket.candidateSets, 0);
  summary.modes[mode] = { finished: finished.length, unfinished: pins.filter((pin) => pin.outcome !== "finished"),
    links, level2: covered, coverage: covered / links, candidateSets, knownCandidateSets: known,
    coverageWithKnownSets: (covered + known) / links,
    pins: finished.map(({ id, links: n, level2, moduleLinks, toolchain }) => ({ id, links: n, level2: level2 + moduleLinks,
      coverage: (level2 + moduleLinks) / n, ...(toolchain && { toolchain }) })),
    buckets: ranked };
  lines.push(`## ${mode === "source" ? "Source-only (default)" : "Go toolchain route (trusted, opt-in)"}`, "",
    `${finished.length} of ${pins.length} pins finished. Level 2: ${num(covered)} / ${num(links)} = **${pct(covered, links)}**. ` +
    `Candidate sets: ${num(candidateSets)}; ${num(known)} already name their full target set (→ ${pct(covered + known, links)} if counted resolved).`, "",
    "| # | Feature | Links | % of all | Cumulative L2 | Known sets | In vendor/ | Pins |", "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...ranked.map((b) => `| ${b.rank} | ${b.feature} | ${num(b.links)} | ${pct(b.links, links)} | ${(100 * b.coverageIfFixedInOrder).toFixed(2)}% | ${num(b.knownCandidateSets)} | ${num(b.vendored)} | ${b.pins} |`),
    "", "| Pin | Links | Level 2 |", "| --- | ---: | ---: |",
    ...summary.modes[mode].pins.map((p) => `| ${p.id} | ${num(p.links)} | ${pct(p.level2, p.links)} |`), "");
}
writeFileSync(output, `${JSON.stringify(summary, null, 1)}\n`);
process.stdout.write(lines.join("\n"));
