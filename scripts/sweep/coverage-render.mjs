// SPDX-License-Identifier: MIT
// The coverage score, plan and sampling reports as Markdown.

import { readFileSync, writeFileSync } from "node:fs";
import { externalEvidenceKinds, modules, repositoryScore, reviewBucket, reviewPopulation, scopes } from "./coverage-rules.mjs";
import { aggregate, auditDesign, boundaryMargin, compare, completion, donorDensity, estimateCoverage, failedRustInfluence, finished, metric, number, percent, points, ratio, reviewedBuckets, storedLibraryLinks, stratumShare } from "./coverage-estimate.mjs";

const names = { go: "Go", rust: "Rust", typescript: "TypeScript / JS", overall: "Overall" };
const variants = [
  ["All files", scopes],
  ["Without bundles", scopes.filter((scope) => scope !== "bundle")],
  ["Without broken fixtures", scopes.filter((scope) => scope !== "broken-fixture")],
  ["Without templates", scopes.filter((scope) => scope !== "template")],
  ["Source only", ["source"]],
];

const mdValue = (value) => value.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
const code = (value) => {
  const delimiter = '`'.repeat(1 + Math.max(0, ...[...value.matchAll(/`+/g)].map(([part]) => part.length)));
  return `${delimiter} ${mdValue(value)} ${delimiter}`;
};

const start = "<!-- sweep:coverage:start -->";
const end = "<!-- sweep:coverage:end -->";
const rustSection = /^### Rust\n[\s\S]*?(?=^### TypeScript \/ JS\n)/m;
export function updatePlan(path, block, rustOnly) {
  const document = readFileSync(path, "utf8");
  const a = document.indexOf(start), b = document.indexOf(end);
  if (a < 0 || b <= a || document.indexOf(start, a + start.length) !== -1 || document.indexOf(end, b + end.length) !== -1) {
    throw Error("Coverage plan must have one ordered pair of generated-section markers");
  }
  if (rustOnly) {
    const current = document.slice(a + start.length, b);
    const generated = block.match(rustSection)?.[0];
    if (!generated || !rustSection.test(current))
      throw Error("Expected a Rust section in both generated plan blocks");
    writeFileSync(path, document.slice(0, a + start.length) +
      current.replace(rustSection, () => generated) + document.slice(b));
    return;
  }
  writeFileSync(path, `${document.slice(0, a + start.length)}\n\n${block.trim()}\n\n${document.slice(b)}`);
}

export function renderScore(repos, input, base, baseline, samples) {
  const lines = ["# SW-3 coverage scoreboard", "",
    `Result package ${code(input.release.package)}. ${base ? `Candidate records replace ${input.repos.length} matching baseline pins.` : `The baseline covers ${repos.length} pinned repositories.`}`,
    "", ...completion(repos, baseline), "", "## B. Coverage of finished graphs", "",
    "Level 2 counts resolved checkout links and named library symbols over all stored links. The assumed column counts Level 2 links with recorded assumptions. Level 1 also credits named library units. Strict-inside excludes the proven outside partition. Raw credits only the stored resolved outcome.",
    "The closed-set alternative adds the sample estimate for verified complete candidate sets. Candidate evaluations reuse the reference sample.", "",
    "| Files counted | Module | Graphs | Level 2 | L2 without assumptions | Assumed L2 links | Level 1 | L2 + verified closed sets (95% interval) | L2 median | Strict-inside weighted / median | Raw |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"];
  const design = auditDesign(repos, samples, baseline);
  for (const [label, allowed] of variants) for (const module of [...modules, "overall"]) {
    const a = aggregate(repos, module, allowed);
    const { closedCoverage, intervals } = estimateCoverage(repos, samples, module, allowed, design);
    const closedRange = intervals.closed.map((n) => percent(ratio(a.weighted.resolved + a.weighted.symbol + Math.min(n, a.weighted.ambiguous), a.weighted.total))).join("–");
    lines.push(`| ${label} | ${names[module]} | ${a.observed} | ${percent(a.weighted.level2)} | ${percent(a.weighted.level2WithoutAssumptions)} | ${number(a.weighted.assumedLevel2)} | ${percent(a.weighted.level1)} | ${percent(closedCoverage)} (${closedRange}) | ${percent(a.median.level2)} | ${percent(a.weighted.adjusted)} / ${percent(a.median.adjusted)} | ${percent(a.weighted.raw)} |`);
  }
  if (base) {
    lines.push("", "### Candidate sampling", "", "| Module | Remaining reference sites used | Missed links outside the remaining projection |",
      "| --- | ---: | ---: |");
    for (const module of modules) {
      const { sampleCount, unaudited } = estimateCoverage(repos, samples, module, scopes, design);
      lines.push(`| ${names[module]} | ${number(sampleCount)} | ${number(unaudited)} |`);
    }
  }
  lines.push("", "## What the released store says about outside links", "",
    "Unit and symbol counts are exact on stored links with proof of outside origin. The final column estimates additional outside sites whose current facts name neither.",
    "The audit recovers these identities from paths, import bindings, named declaring traits or directives. The target-ID slot points to a symbol in a captured file. The released graph has no first-class external target nodes.", "",
    "| Module | Proven outside | Named unit, including L2 | Unit only | Unit and symbol | Neither, proven outside | Additional outside with neither (95% interval) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const module of [...modules, "overall"]) {
    const a = estimateCoverage(repos, samples, module, scopes, design);
    const m = a.measured;
    lines.push(`| ${names[module]} | ${[m.provenOutside, m.identifiedUnit, m.unitOnly, m.symbol, m.neither].map(number).join(" | ")} | ${number(a.outside)} (${a.intervals.outside.map(number).join("–")}) |`);
  }
  lines.push("", "### Recorded library identities by encoding", "",
    "| Module | Encoding | Level 1 only | Level 2 | Example |",
    "| --- | --- | ---: | ---: | --- |");
  const libraryExamples = repos.flatMap((repo) => (repo.libraryExamples ?? []).map((site) => ({ repo: repo.id, ...site })));
  for (const module of modules) for (const encoding of externalEvidenceKinds) {
    const counts = [0, 0, 0];
    for (const repo of repos.filter(finished)) for (const row of repo.breakdown) {
      if (row[0] === module && row[10] === encoding) counts[row[9]] += row[7];
    }
    if (!counts[1] && !counts[2]) continue;
    const example = libraryExamples.find((site) => site.module === module && site.evidence === encoding && site.level === (counts[2] ? 2 : 1));
    const location = example ? `${example.repo} ${code(`${example.file}:${example.line}`)} ${code([example.unit, example.symbol].filter(Boolean).join(" → "))}` : "—";
    lines.push(`| ${names[module]} | ${encoding} | ${number(counts[1])} | ${number(counts[2])} | ${location} |`);
  }
  lines.push("", "## Source scopes", "", "Counts include every observed link. Broken and template files that produced no links appear in the failed-source column.", "",
    "| Module | Scope | Resolved | Ambiguous | Inside | Outside | Unclassified | Failed source files |", "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const module of modules) for (const scope of scopes) {
    const score = aggregate(repos, module, [scope]).weighted;
    const failed = repos.flatMap((repo) => repo.failedSources ?? []).filter((row) => row.module === module && row.scope === scope).reduce((sum, row) => sum + row.files, 0);
    lines.push(`| ${names[module]} | ${scope} | ${[score.resolved, score.ambiguous, score.inside, score.outside, score.unclassified, failed].map(number).join(" | ")} |`);
  }
  lines.push("", "## Repository results", "", "Totals include every module in a finished checkout. For each attempt, the archive holds the full link breakdown and the explicit inside, outside and unclassified counts for every file scope.", "",
    "| Repository | Selected language | Outcome | Links | Proven outside | Level 2 | L2 without assumptions | Assumed L2 links | Level 1 | Strict-inside | Raw | Source-only L2 |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const repo of repos.filter(finished)) {
    const a = metric(repo, "overall", scopes), b = metric(repo, "overall", ["source"]);
    lines.push(`| ${repo.id} | ${names[repo.language]} | ${repo.outcome} | ${number(a.total)} | ${number(a.provenOutside)} | ${percent(a.level2)} | ${percent(a.level2WithoutAssumptions)} | ${number(a.assumedLevel2)} | ${percent(a.level1)} | ${percent(a.adjusted)} | ${percent(a.raw)} | ${percent(b.level2)} |`);
  }
  lines.push("", "## Rust failed-file influence", "", "These are exact stored unresolved counts. The eligible column uses the earlier audit disposition. The L2 misses column retains tainted library sites whose symbol is unproved. One site with both failure and receiver reasons belongs to the taint item.", "",
    "| Repository | Unresolved with failed-file reason | Earlier eligible | L2 misses | Tainted and blocked | Also receiver-unverified | All unresolved marked blocked |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const repo of repos) {
    const a = failedRustInfluence(repo);
    if (a.total || repo.failedSources?.some(({ module }) => module === "rust")) {
      lines.push(`| ${repo.id} | ${[a.total, a.eligible, a.missing, a.blocked, a.receivers, a.allBlocked].map(number).join(" | ")} |`);
    }
  }
  const checks = ["gin-gonic/gin", "yargs/yargs", "alacritty/alacritty"].flatMap((id) => {
    const repo = repos.find((row) => row.id === id && finished(row));
    if (!repo) return [];
    const a = metric(repo, repo.language, scopes);
    const imports = repositoryScore(repo.breakdown, (module, _, kind) => module === repo.language && kind === "imports");
    return [[id, a.outside, a.inside + a.outside + a.unclassified, imports.outside, imports.inside + imports.outside + imports.unclassified]];
  });
  if (checks.length) {
    lines.push("", "## Outside-link review checks", "", "These counts use source evidence from the full primary-module breakdown for the SW-1 review cases. For example, yargs imports its own build output, so `missing-module` on those relative paths remains inside. Unproven package links and return types stay unclassified.", "",
      "| Repository | Outside / unresolved | Outside / unresolved imports |", "| --- | ---: | ---: |");
    for (const [id, outside, unresolved, outsideImports, unresolvedImports] of checks) {
      lines.push(`| ${id} | ${number(outside)} / ${number(unresolved)} (${percent(ratio(outside, unresolved))}) | ${number(outsideImports)} / ${number(unresolvedImports)} |`);
    }
  }
  return lines.join("\n") + "\n";
}

export function renderPlan(repos, baseline, items, samples, isProgress, installed) {
  const lines = [...completion(repos, baseline), "", "## B. Coverage of finished graphs"];
  const active = new Map(repos.filter(finished).map((repo) => [repo.id, repo]));
  const currentFailures = [...active.values()].flatMap((repo) => repo.failedSources.map((row) => ({ ...row, repo: repo.id })));
  const previousFailures = baseline.filter((repo) => finished(repo) && active.has(repo.id)).flatMap((repo) => repo.failedSources);
  const tainted = repos.map((repo) => failedRustInfluence(repo)).filter((row) => row.missing);
  const design = auditDesign(repos, samples, baseline);
  const example = ({ repo, file, line, code: source }) => `${repo} ${code(`${file}:${line}`)} ${code(source)}`;
  for (const module of modules) {
    const forecast = estimateCoverage(repos, samples, module, scopes, design);
    const { measured, support } = forecast;
    const gain = (row) => ratio(row.inside + row.outside, measured.total) ?? 0;
    const density = donorDensity(baseline, module);
    const rows = items.filter((item) => item.module === module).map((item) => {
      const remaining = support.get(item.id) ?? { inside: 0, outside: 0, repos: new Set() };
      const reviewed = samples.filter((row) => row.item === item.id);
      const verified = reviewed.filter((sample) => {
        const facts = active.get(sample.repo)?.checks?.[sample.key] ?? [];
        const settled = (fact) => sample.label === "outside" ? fact.library?.level === 2 : fact.state === "resolved";
        return facts.length && facts.every(settled) && sample.observations.some((fact) => !settled(fact));
      }).length;
      const exactOutside = measured.gaps.get(item.id) ?? 0;
      const affected = new Set(remaining.repos);
      if (exactOutside) for (const repo of active.values()) {
        if (repo.breakdown.some((link) => link[0] === module && link[11] === item.id)) affected.add(repo.id);
      }
      const row = { ...item, inside: remaining.inside, outside: remaining.outside + exactOutside,
        links: number(remaining.inside + remaining.outside + exactOutside), repos: `≥${affected.size}`, status: "open" };
      if (item.representation) {
        const stored = [...active.values()].map((repo) => storedLibraryLinks(repo, module)).filter(Boolean);
        row.links = stored.length ? `${number(stored.reduce((a, b) => a + b))} stored links` : `${number(measured.identifiedUnit)} named links`;
        row.repos = String(stored.length || [...active.values()].filter((repo) => metric(repo, module, scopes).identifiedUnit).length);
        if (stored.length) row.status = "stored targets available";
      }
      if (verified) {
        row.status = verified === reviewed.length ? `all ${verified} reference sites settled`
          : `open · ${verified}/${reviewed.length} reference sites settled`;
      }
      if (item.libraryLinkKind) {
        const stored = [...active.values()].reduce((total, repo) => total + storedLibraryLinks(repo, module, item.libraryLinkKind), 0);
        if (stored) row.status += ` · ${number(stored)} stored library links by path`;
      }
      if (item.exact) {
        row.links = `${number(tainted.reduce((sum, entry) => sum + entry.missing, 0))} exact L2 misses`;
        row.repos = String(tainted.length);
        const before = baseline.filter((repo) => active.has(repo.id)).reduce((sum, repo) => sum + failedRustInfluence(repo).missing, 0);
        const after = tainted.reduce((sum, entry) => sum + entry.missing, 0);
        if (isProgress && after < before) row.status = `open · ${number(before - after)} fewer flagged links`;
      }
      if (item.family) {
        const matches = (failure) => failure.module === module && failure.family === item.family;
        const failed = currentFailures.filter(matches);
        const files = failed.reduce((sum, entry) => sum + entry.files, 0);
        const before = previousFailures.filter(matches).reduce((sum, entry) => sum + entry.files, 0);
        row.links = `~${number(failed.reduce((sum, entry) => sum + entry.lines * density, 0))} missing`;
        row.repos = String(new Set(failed.map((entry) => entry.repo)).size);
        if (isProgress && files < before) row.status = files ? `open · ${before - files} fewer failed files` : "zero failed files in current graphs";
      }
      return row;
    });
    const noBundles = aggregate(repos, module, scopes.filter((scope) => scope !== "bundle")).weighted;
    lines.push("", `### ${names[module]}`, "",
      `**Level 2 ${percent(measured.level2)}** · Level 1 ${percent(measured.level1)} · Strict-inside ${percent(measured.adjusted)} · Raw ${percent(measured.raw)}.`,
      `**If verified closed sets count** ${percent(forecast.closedCoverage)}. Crediting every ambiguous link would give an arithmetic upper bound of ${percent(forecast.closedUpper)}.`, "");
    if (measured.assumedLevel2) {
      lines.push(`**Level 2 excluding recorded assumptions** ${percent(measured.level2WithoutAssumptions)} · ${number(measured.assumedLevel2)} assumed Level 2 links.`, "");
    }
    if (module === "typescript") lines.push(`**Bundle scope** ${percent(measured.level2)} including bundles and ${percent(noBundles.level2)} without them. Should checked-in minified bundles count toward the release target?`, "");
    if (module === "typescript" && installed)
      lines.push(`**Paired dependency sweep** ${installed.totals}. Pins without a completed installed graph use their bare figure.`, "");
    if (module === "typescript" && installed?.unbuilt)
      lines.push(`**Through an unbuilt workspace entry, plain tsc build** · ${number(installed.unbuilt.bare)} bare · ${number(installed.unbuilt.installed)} installed.`, "");
    if (module === "typescript" && installed?.workspace) {
      const { bare, installed: withDependencies, bareAssumed, installedAssumed } = installed.workspace;
      lines.push(`**Excluding \`ts-unbuilt-entry-is-compiler-emit\`** · ${bare} bare · ${withDependencies} installed. The assumption supplies ${number(bareAssumed)} bare and ${number(installedAssumed)} installed Level 2 links.`, "");
    }
    lines.push("| Support item | Kind | Links | Repositories | Points | Running total | Examples | Status |",
      "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |");
    const kind = { inside: "Inside target", library: "Library target", both: "Both" };
    let covered = measured.resolved + measured.symbol;
    const score = () => ratio(covered, measured.total);
    rows.sort((a, b) => gain(b) - gain(a) || compare(a.id, b.id));
    for (const row of rows) {
      covered += row.inside + row.outside;
      lines.push(`| ${mdValue(row.title)} | ${kind[row.kind]} | ${row.links} | ${row.repos} | ${points(gain(row))} | ${percent(score())} | ${row.examples.map(example).join("<br>")} | ${row.status} |`);
    }
    const wholeUnit = measured.gaps.get("whole-unit") ?? 0;
    const intrinsics = forecast.intrinsic + (measured.gaps.get("intrinsic") ?? 0);
    const unattributedOutside = measured.gaps.get("unknown") ?? 0;
    lines.push("", `**${percent(measured.level2)} baseline → ${percent(score())} after the listed items (+${points((score() ?? 0) - (measured.level2 ?? 0))}) → ${percent(forecast.ceiling)} source-only ceiling.** ${number(forecast.unknownUnresolved)} unresolved links remain unexplained (${percent(forecast.unexplained)} of links estimated inside or still unclassified). ${number(forecast.dynamic)} estimated links have valid alternatives, ${number(wholeUnit)} name a unit only by design, and ${number(intrinsics)} are language intrinsics without a library symbol.`,
      `About ${number(forecast.dependency)} links need dependency information (${forecast.intervals.dependency.map(number).join("–")} from the sample and exact gaps). The ${percent(forecast.ceilingWithMetadata)} ceiling assumes all of those misses are recovered.`);
    if (module === "go" && forecast.ceiling !== null && forecast.ceiling < 0.9) {
      lines.push(`Go stays below 90% on the source-only Level 2 estimate (${percent(forecast.ceiling)}).`);
    }
    if (module === "go" && forecast.ceiling !== null) {
      const recordedBuiltins = measured.gaps.get("intrinsic") ?? 0;
      const withBuiltins = ratio(measured.resolved + measured.symbol + recordedBuiltins, measured.total);
      lines.push(`**Should identified Go builtins count?** The current Level 2 measure gives ${percent(measured.level2)} and a source-only ceiling of ${percent(forecast.ceiling)}. Crediting the ${number(recordedBuiltins)} recorded builtin links would give ${percent(withBuiltins)} and a ceiling of ${percent(forecast.ceiling + recordedBuiltins / measured.total)}.`);
      if (forecast.intrinsic) {
        lines.push(`If the estimated ${number(forecast.intrinsic)} additional intrinsic calls were also identified, the ceiling would be ${percent(forecast.ceiling + intrinsics / measured.total)}.`);
      }
    }
    if (unattributedOutside) lines.push(`${number(unattributedOutside)} proved outside links also lack an identified support shape.`);
    if (module === "rust") {
      const modelled = rows.filter((row) => ["rust-value", "rust-let"].includes(row.id)).reduce((sum, row) => sum + gain(row), 0);
      lines.push(`The previous strict-inside plan assigned about 22 pp to local binding anchors and source-only local receiver inference. Those choices account for ${points(modelled)} on this denominator. The library receiver item requires the declaring owner. A checkout trait declaring the same method or a local type shadowing the imported name must be ruled out before taking library credit from a receiver.`);
    }
  }
  return lines.join("\n");
}

export function renderSampling(repos, samples) {
  const grouped = Map.groupBy(samples, (sample) => reviewBucket(sample.stratum, sample.scope, sample.disposition));
  const population = [...reviewPopulation(repos)].sort(([a], [b]) => compare(a, b));
  const reviewed = reviewedBuckets(repos, samples);
  const siteCounts = new Map();
  for (const repo of repos.filter(finished)) for (const [key, n] of Object.entries(repo.reviewSites)) {
    siteCounts.set(key, (siteCounts.get(key) ?? 0) + n);
  }
  const lines = [
    "# Source sample review", "",
    `The fixed seed selected **${number(samples.length)}** distinct sites within their strata. Each has a review label, source basis and the current observed link multiplicity in [the sample archive](samples.json.gz).`, "",
    "Strata use the recorded reason family, source scope and audit disposition. Equal-probability site samples use the smallest hashes within each stratum. All links at each selected site contribute. The estimates multiply the link-weighted sample share by the exact link population in the stratum.",
    "Intervals use per-stratum ratio-estimator variance with a finite-population correction on site counts. The normal interval sums those variances and bounds covariance when strata share a source-site hash. A noncensus stratum with fewer than two sites contributes its full possible range. For a noncensus sample with all or no matches, a conservative zero-hit bound allows for an unseen category and its unsampled link multiplicity. Source judgment and missed origins can add error.", "",
    "| Bucket | Sites sampled | Stored links at those sites | Inside misses | Outside L2 | Outside L1 only | Outside neither | Valid alternatives | Cannot tell |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const [key, rows] of [...grouped].sort(([a], [b]) => compare(a, b))) {
    const counts = [0, 0, 0, 0, 0, 0];
    for (const sample of rows) for (const fact of sample.observations) {
      if (fact.library?.level === 2) counts[1] += fact.links;
      else if (fact.library?.level === 1) counts[2] += fact.links;
      else if (fact.library?.level === 0 || sample.label === "outside") counts[3] += fact.links;
      else if (sample.label === "support") counts[0] += fact.links;
      else if (sample.label === "dynamic") counts[4] += fact.links;
      else counts[5] += fact.links;
    }
    lines.push(`| ${code(key)} | ${rows.length} | ${counts.reduce((n, v) => n + v, 0)} | ${counts.join(" | ")} |`);
  }
  lines.push("", "### Remaining strata after exact outside identification", "",
    "| Bucket | Population sites | Population links | Reviewed sites | Reviewed links | Outside share (95% interval) |",
    "| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const [key, count] of population) {
    const sites = [...reviewed.get(key)?.values() ?? []];
    const n = siteCounts.get(key) ?? 0;
    const { share, variance } = stratumShare(sites, n, "outside");
    const radius = variance === null ? 1 : 1.96 * Math.sqrt(variance);
    const { lower, upper } = boundaryMargin(share, sites, n, count);
    const interval = [Math.max(0, share - radius - lower / count), Math.min(1, share + radius + upper / count)].map(percent).join("–");
    const links = sites.reduce((sum, site) => sum + site.links, 0);
    lines.push(`| ${code(key)} | ${number(n)} | ${number(count)} | ${sites.length} | ${links} | ${sites.length ? `${percent(share)} (${interval})` : "—"} |`);
  }
  const closed = samples.filter((sample) => sample.closed);
  lines.push("", "### Reviewed closed candidate sets", "");
  if (!closed.length) lines.push("The reviewed sites established no complete candidate set.");
  for (const sample of closed) lines.push(`- ${sample.repo} ${code(`${sample.file}:${sample.line}`)}. ${sample.closed}`);
  lines.push("", "### Library misses that need dependency information", "");
  for (const module of modules) {
    const examples = samples.filter((sample) => sample.horizon === "dependency" && sample.stratum.startsWith(`${module}:`)).slice(0, 2);
    for (const sample of examples) lines.push(`- **${names[module]}** ${sample.repo} ${code(`${sample.file}:${sample.line}`)}. ${sample.basis}`);
  }
  lines.push("", "### Support labels within each sampled bucket", "",
    "| Bucket | Label and sampled count |", "| --- | --- |");
  for (const [key, rows] of [...grouped].sort(([a], [b]) => compare(a, b))) {
    const items = Map.groupBy(rows.filter((sample) => sample.item), (sample) => sample.item);
    if (items.size) {
      lines.push(`| ${code(key)} | ${[...items].sort(([a], [b]) => compare(a, b))
        .map(([item, matches]) => `${code(item)} ${matches.length}`).join(", ")} |`);
    }
  }
  const reasons = Map.groupBy(samples.filter((sample) => sample.label === "unknown"), (sample) => sample.basis);
  lines.push("", "## Cannot-tell labels", "");
  for (const [basis, rows] of [...reasons].sort(([a], [b]) => compare(a, b))) {
    const first = rows[0];
    lines.push(`- ${rows.length} sites. ${basis} Example ${first.repo} ${code(`${first.file}:${first.line}`)}.`);
  }
  lines.push("", "## Cross-checks from the tool-comparison candidates", "",
    "All counts here come from this sweep. The comparison supplied shapes to look for. Sample counts below are observations. The support tables estimate each shape's eligible links using the full bucket sizes. The direct scans count only their stated syntax and matching rules. [Comparison report](../sw-2/summary.md)", "",
    "| Stored graph shape | Labelled sites | Example |", "| --- | ---: | --- |");
  const shapes = [
    ["TypeScript sibling workspace package", ["ts-workspace"]],
    ["TypeScript nested function", ["ts-nested-function"]],
    ["TypeScript missing package config preset", ["ts-config-preset"]],
    ["TypeScript member of an object type", ["ts-object-member"]],
    ["Rust typed local or builder-chain receiver", ["rust-let", "rust-chain"]],
    ["Rust name brought into scope by a checkout glob", ["rust-glob"]],
    ["Rust Self or self dispatch through a trait impl", ["rust-self-trait"]],
    ["Rust call through an explicit use binding", ["rust-imported-function"]],
    ["Go member through an indexed or ranged value", ["go-container", "go-range"]],
  ];
  const examples = (rows) => [...new Set(rows.map(({ repo, file, line }) => `${repo} ${code(`${file}:${line}`)}`))]
    .slice(0, 2).join("<br>") || "—";
  for (const [shape, items] of shapes) {
    const matches = samples.filter((sample) => items.includes(sample.item));
    lines.push(`| ${shape} | ${matches.length} | ${examples(matches)} |`);
  }
  const goDynamic = samples.filter((sample) => sample.stratum.startsWith("go:") && sample.kind === "calls" &&
    sample.label === "dynamic" && /interface/i.test(sample.basis));
  lines.push(`| Go interface dispatch retained as runtime ambiguity | ${goDynamic.length} | ${examples(goDynamic)} |`);
  const workspace = repos.flatMap((repo) => (repo.workspaceMisses ?? []).map((row) => ({ repo: repo.id, ...row })));
  const workspaceCount = workspace.reduce((sum, row) => sum + row.links, 0);
  lines.push("", `Tracked npm and pnpm manifests identified **${number(workspaceCount)}** stored ` +
    `unresolved links from ${new Set(workspace.map((entry) => entry.repo)).size} repositories naming a sibling workspace package. ` +
    "The strict denominator retains them. A package-name match establishes that the package is checked in. The source review also checks member and subpath context.");
  if (workspace.length) {
    lines.push("", "| Repository | Sibling packages | Links | Example |", "| --- | ---: | ---: | --- |");
    for (const [repo, rows] of Map.groupBy(workspace, (row) => row.repo)) {
      lines.push(`| ${repo} | ${rows.length} | ${number(rows.reduce((sum, row) => sum + row.links, 0))} | ${examples(rows.flatMap((row) =>
        row.examples.map((example) => ({ repo, ...example }))))} |`);
    }
  }
  const t3 = repos.find((repo) => repo.id === "pingdotgg/t3code" && repo.commit.startsWith("ea20e80") && finished(repo));
  if (t3 && !t3.workspaceMisses?.length) {
    lines.push("", "The sweep pins T3 Code at `ea20e80`, which declares a Bun workspace in package.json. The comparison used a different pnpm pin. The T3 Code sweep graph had no external-package edges with confirmed sibling package names.");
  }
  lines.push("", "### Candidate sites that have no stored link", "",
    "These source checks report visible omissions outside the graph denominator. TypeScript checks unique in-file callable declarations used as shorthand and explicitly typed object members. Go checks bare receiver names with package variable declarations and standalone identifier keys in explicit map literals with package declarations. A same-name declaration is a lead for review where source scope could shadow it. The totals describe these detectable patterns.", "",
    "| Source shape | Candidate sites | Repositories | Example |", "| --- | ---: | ---: | --- |");
  const omitted = repos.flatMap((repo) => (repo.sourceOmissions ?? []).map((row) => ({ repo: repo.id, ...row })));
  for (const [family, title] of [
    ["ts-object-member", "TypeScript member on an explicitly typed object"],
    ["ts-shorthand-function", "TypeScript shorthand passing a function"],
    ["go-package-receiver", "Go package variable used as a receiver"],
    ["go-map-key", "Go package name used as a map-literal key"],
  ]) {
    const rows = omitted.filter((row) => row.family === family);
    lines.push(`| ${title} | ${number(rows.reduce((sum, row) => sum + row.sites, 0))} | ${rows.length} | ${examples(rows.flatMap((row) =>
      row.examples.map((example) => ({ repo: row.repo, ...example }))))} |`);
  }
  return lines.join("\n") + "\n";
}
