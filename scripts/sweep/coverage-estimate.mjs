// SPDX-License-Identifier: MIT
// Coverage arithmetic: per-repository aggregates, the installed-dependency
// comparison and the stratified estimate with its audit design.

import { libraryScore, reviewPopulation, rustTaint, scopes } from "./coverage-rules.mjs";

export const number = (n) => Math.round(n).toLocaleString("en-US");
export const percent = (n) => n === null ? "—" : `${(n * 100).toFixed(2)}%`;
export const points = (n) => `${(n * 100).toFixed(2)} pp`;
export const ratio = (n, d) => d ? n / d : null;
export const finished = (repo) => repo.outcome === "finished";

export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function median(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

export function installedCoverage(bare, installed) {
  const pins = new Map(bare.map((repo) => [repo.id, repo]));
  const rows = installed.repos.map((repo) => {
    const previous = pins.get(repo.id);
    if (!previous || previous.commit !== repo.commit || previous.language !== "typescript" || !finished(previous))
      throw Error(`Installed coverage needs a finished bare TypeScript pin for ${repo.id}`);
    return { previous, repo, usable: finished(repo) && repo.install?.status === "installed" };
  });
  const before = aggregate(rows.map(({ previous }) => previous), "typescript").weighted;
  const after = aggregate(rows.map(({ previous, repo, usable }) => usable ? repo : previous), "typescript").weighted;
  const completed = rows.filter(({ usable }) => usable).length;
  const workspaceAssumption = rows.every(({ previous, repo, usable }) =>
    Number.isSafeInteger(previous.unbuiltWorkspaceAssumedLinks) &&
    (!usable || Number.isSafeInteger(repo.unbuiltWorkspaceAssumedLinks)));
  const countAssumed = (repo) => repo.unbuiltWorkspaceAssumedLinks ?? 0;
  const withoutWorkspaceAssumption = (score, count) =>
    ratio(score.resolved + score.symbol - count, score.total);
  const bareAssumed = rows.reduce((sum, { previous }) => sum + countAssumed(previous), 0);
  const installedAssumed = rows.reduce((sum, { previous, repo, usable }) =>
    sum + countAssumed(usable ? repo : previous), 0);
  const workspace = workspaceAssumption ? {
    bare: percent(withoutWorkspaceAssumption(before, bareAssumed)),
    installed: percent(withoutWorkspaceAssumption(after, installedAssumed)),
    bareAssumed, installedAssumed,
  } : undefined;
  const totals = `${percent(before.level2)} bare · ${percent(after.level2)} with installed declarations · ${completed}/${rows.length} pins installed and indexed`;
  const table = [
    "", "## TypeScript installed coverage", "", totals, "",
    ...(workspace ? [
      `Excluding \`ts-unbuilt-entry-is-compiler-emit\` · ${workspace.bare} bare · ${workspace.installed} installed.`, "",
      "| Pin | Bare Level 2 | Bare without entry assumption | Installed Level 2 | Installed without entry assumption | Installation |",
      "| --- | ---: | ---: | ---: | ---: | --- |",
    ] : [
      "| Pin | Bare Level 2 | Installed Level 2 | Installation |",
      "| --- | ---: | ---: | --- |",
    ]),
    ...rows.map(({ previous, repo, usable }) => {
      const a = aggregate([previous], "typescript").weighted;
      const b = usable ? aggregate([repo], "typescript").weighted : a;
      const status = [repo.install?.manager, usable ? "installed" : repo.install?.reason ?? repo.outcome].filter(Boolean).join(" · ");
      if (workspace) {
        const bareRate = withoutWorkspaceAssumption(a, countAssumed(previous));
        const installedRate = withoutWorkspaceAssumption(b, countAssumed(usable ? repo : previous));
        return `| ${repo.id} | ${percent(a.level2)} | ${percent(bareRate)} | ${percent(b.level2)} | ${percent(installedRate)} | ${status} |`;
      }
      return `| ${repo.id} | ${percent(a.level2)} | ${percent(b.level2)} | ${status} |`;
    }), "",
  ].join("\n");
  const unbuilt = rows.every(({ previous }) => previous.unbuiltWorkspaceLinks !== undefined)
    ? {
        bare: rows.reduce((sum, { previous }) => sum + previous.unbuiltWorkspaceLinks, 0),
        installed: rows.reduce((sum, { previous, repo, usable }) => sum + ((usable ? repo : previous).unbuiltWorkspaceLinks ?? 0), 0),
      }
    : undefined;
  return { totals, table, unbuilt, workspace };
}

export const metric = (repo, module, allowed) => libraryScore(repo.breakdown ?? [], (language, scope) =>
  (module === "overall" || module === language) && allowed.includes(scope));

export const storedLibraryLinks = (repo, module, kind) => (repo.breakdown ?? []).reduce((total, row) =>
  total + (row[0] === module && row[2] === "library" && (!kind || row[1] === kind) ? row[7] : 0), 0);

export function failedRustInfluence(repo, allowed = scopes) {
  const result = { total: 0, eligible: 0, missing: 0, blocked: 0, receivers: 0, allBlocked: 0 };
  for (const [module, , outcome, reason, uncertainty, scope, disposition, count, blocked, level] of repo.breakdown ?? []) {
    if (module !== "rust" || outcome !== "unresolved" || !allowed.includes(scope)) continue;
    result.allBlocked += blocked;
    if (!rustTaint(reason, uncertainty)) continue;
    result.total += count;
    if (level !== 2) result.missing += count;
    result.blocked += blocked;
    if (disposition !== "outside") result.eligible += count;
    if ([reason, uncertainty].some((value) => value?.includes("receiver-type-unverified"))) result.receivers += count;
  }
  return result;
}

export function aggregate(repos, module, allowed = scopes) {
  const observed = repos.filter(finished).map((repo) => metric(repo, module, allowed));
  const weighted = libraryScore(repos.filter(finished).flatMap((repo) => repo.breakdown), (language, scope) =>
    (module === "overall" || module === language) && allowed.includes(scope));
  const raw = observed.map((score) => score.raw).filter((n) => n !== null);
  const adjusted = observed.map((score) => score.adjusted).filter((n) => n !== null);
  const level2 = observed.map((score) => score.level2).filter((n) => n !== null);
  return {
    weighted, median: { raw: median(raw), adjusted: median(adjusted), level2: median(level2) },
    observed: raw.length,
  };
}

export function donorDensity(repos, module) {
  return median(repos.filter((repo) => finished(repo) && repo.language === module).flatMap((repo) => {
    const lines = repo.sourceFiles.find((row) => row.module === module && row.scope === "source")?.readableLines;
    return lines ? [metric(repo, module, ["source"]).total / lines] : [];
  })) ?? 0;
}

// Ratio estimate for a simple random sample of source sites within one
// stratum. A site can carry several stored links. Linearise on link totals
// per site and apply the finite-population correction to the site sample.
export function stratumShare(sites, populationSites, category) {
  const n = sites.length;
  if (!n) return { share: 0, variance: null };
  const links = sites.reduce((sum, site) => sum + site.links, 0);
  const value = (site) => site[category] ?? 0;
  const share = sites.reduce((sum, site) => sum + value(site), 0) / links;
  if (n === populationSites) return { share, variance: 0 };
  if (n < 2 || n > populationSites) return { share, variance: null };
  const residuals = sites.reduce((sum, site) => sum + (value(site) - share * site.links) ** 2, 0);
  return { share, variance: (1 - n / populationSites) * residuals / (n - 1) / n / (links / n) ** 2 };
}

// A noncensus sample containing only one outcome has zero observed
// variance. Bound the unsampled site share using the probability of zero
// hits, and allow all unsampled link multiplicity to fall in that tail.
export function boundaryMargin(share, sites, populationSites, populationLinks) {
  const margin = { lower: 0, upper: 0 };
  if (!sites.length || sites.length >= populationSites || share > 0 && share < 1) return margin;
  const sampledLinks = sites.reduce((sum, site) => sum + site.links, 0);
  const extra = Math.max(0, populationLinks - populationSites - (sampledLinks - sites.length));
  const siteTail = Math.min(populationSites - sites.length, populationSites * -Math.expm1(Math.log(0.025) / sites.length));
  margin[share === 0 ? "upper" : "lower"] = Math.min(populationLinks, siteTail + extra);
  return margin;
}

const reviewable = (fact) => fact.state === "unresolved" || fact.state === "ambiguous";

// The draw was stratified before the candidate ran. Pair multiplicities at
// each source site, preferring unchanged observations, then reason-only
// moves. A changed outcome stops contributing its original miss weight.
function referencePairs(draw, current) {
  const pairs = draw.filter(({ fact }) => reviewable(fact)).map((row) => ({ ...row, left: row.fact.links, remaining: [] }));
  const available = current.map((fact) => ({ fact, left: fact.links }));
  for (const matches of [
    (a, b) => a.bucket === b.bucket && a.state === b.state,
    (a, b) => a.state === b.state,
  ]) for (const pair of pairs) for (const next of available) {
    if (!pair.left || !next.left || !matches(pair.fact, next.fact)) continue;
    const count = Math.min(pair.left, next.left);
    pair.left -= count;
    next.left -= count;
    pair.remaining.push({ ...next.fact, links: count });
  }
  return pairs;
}

export function reviewedBuckets(repos, samples) {
  const active = new Map(repos.filter(finished).map((row) => [row.id, row]));
  const grouped = new Map();
  for (const rows of Map.groupBy(samples, (row) => row.key).values()) {
    const repo = active.get(rows[0].repo);
    const draw = rows.flatMap((sample) => sample.observations.map((fact) => ({ sample, fact })));
    const pairs = repo?.checks ? referencePairs(draw, repo.checks[rows[0].key] ?? []) : draw
      .filter(({ fact }) => reviewable(fact)).map((row) => ({ ...row, remaining: repo ? [row.fact] : [] }));
    for (const { sample, fact, remaining } of pairs) {
      const sites = grouped.get(fact.bucket) ?? new Map();
      grouped.set(fact.bucket, sites);
      const site = sites.get(sample.key) ?? { ...sample, links: 0, remaining: 0, outside: 0, dependency: 0, dynamic: 0, closed: 0, unknown: 0 };
      site.links += fact.links;
      for (const next of remaining.filter(reviewable)) {
        site.remaining += next.links;
        if (sample.label === "outside") site.outside += next.links;
        if (sample.horizon === "dependency") site.dependency += next.links;
        if (sample.horizon === "intrinsic") site.intrinsic = (site.intrinsic ?? 0) + next.links;
        if (sample.label === "dynamic") site.dynamic += next.links;
        if (sample.label === "unknown") site.unknown += next.links;
        const candidateKey = next.candidateKey ?? (!repo?.checks ? sample.candidateKey : null);
        if (next.state === "ambiguous" && sample.closed && candidateKey === sample.candidateKey) site.closed += next.links;
      }
      sites.set(sample.key, site);
    }
  }
  return grouped;
}

function designDomain(bucket) {
  const [module, , scope, disposition] = bucket.split(":");
  return `${module}:${scope}:${disposition === "eligible" ? "ambiguous" : "unresolved"}`;
}

export function auditDesign(repos, samples, baseline = repos) {
  const population = reviewPopulation(baseline);
  const grouped = reviewedBuckets(repos, samples);
  const sitePopulation = new Map();
  for (const repo of baseline.filter(finished)) for (const [bucket, count] of Object.entries(repo.reviewSites)) {
    sitePopulation.set(bucket, (sitePopulation.get(bucket) ?? 0) + count);
  }
  const remaining = new Map();
  const actual = new Map();
  for (const [key, count] of reviewPopulation(repos)) {
    const domain = designDomain(key);
    actual.set(domain, (actual.get(domain) ?? 0) + count);
  }
  for (const [key, count] of population) {
    const domain = designDomain(key);
    const sites = [...grouped.get(key)?.values() ?? []];
    const weight = stratumShare(sites, sitePopulation.get(key) ?? 0, "remaining").share;
    remaining.set(domain, (remaining.get(domain) ?? 0) + count * weight);
  }
  const factors = new Map([...remaining].map(([key, count]) => [key, count ? Math.min(1, (actual.get(key) ?? 0) / count) : 1]));
  return { population, grouped, sitePopulation, factors, actual, remaining, baseline };
}

export function estimateCoverage(repos, samples, module, allowed = scopes, design = auditDesign(repos, samples)) {
  const { population, grouped, sitePopulation, factors, actual, remaining, baseline } = design;
  const measured = aggregate(repos, module, allowed).weighted;
  const output = { measured, support: new Map(), outside: 0, dynamic: 0, closed: 0, dependency: 0, intrinsic: 0,
    unknownUnresolved: 0, insideOrUnknownUnresolved: 0, unaudited: 0, sampleCount: 0 };
  const variance = { outside: 0, dependency: 0, closed: 0 };
  const stratumVariances = new Map();
  const tails = Object.fromEntries(Object.keys(variance).map((category) => [category, { lower: 0, upper: 0 }]));
  const proven = (gap) => measured.gaps.get(gap) ?? 0;
  for (const [key, total] of actual) {
    const [language, scope, disposition] = key.split(":");
    if ((module !== "overall" && module !== language) || !allowed.includes(scope)) continue;
    const remainder = Math.max(0, total - (remaining.get(key) ?? 0));
    output.unaudited += remainder;
    if (disposition === "unresolved") {
      output.insideOrUnknownUnresolved += total;
      output.unknownUnresolved += remainder;
    }
  }
  for (const [key, count] of population) {
    const [language, , scope, disposition] = key.split(":");
    if ((module !== "overall" && language !== module) || !allowed.includes(scope)) continue;
    const sites = [...grouped.get(key)?.values() ?? []];
    const ambiguous = disposition === "eligible";
    const scale = factors.get(designDomain(key)) ?? 1;
    output.sampleCount += sites.filter((site) => site.remaining > 0).length;
    for (const category of ["outside", "dynamic", "closed", "dependency", "intrinsic", "unknown"]) {
      if (category === "closed" && !ambiguous) continue;
      const populationSites = sitePopulation.get(key) ?? 0;
      const { share, variance: within } = stratumShare(sites, populationSites, category);
      if (!ambiguous && (category === "outside" || category === "dynamic")) output.insideOrUnknownUnresolved -= scale * count * share;
      if (category === "unknown") {
        if (!ambiguous) output.unknownUnresolved += scale * count * share;
        continue;
      }
      output[category] += scale * count * share;
      if (Object.hasOwn(variance, category)) {
        if (within === null) {
          tails[category].lower += scale * count * share;
          tails[category].upper += scale * count * (1 - share);
        } else {
          const { lower, upper } = boundaryMargin(share, sites, populationSites, count);
          tails[category].lower += scale * lower;
          tails[category].upper += scale * upper;
          const value = (scale * count) ** 2 * within;
          variance[category] += value;
          if (!stratumVariances.has(key)) stratumVariances.set(key, {});
          stratumVariances.get(key)[category] = value;
        }
      }
    }
    const reviewedLinks = sites.reduce((sum, site) => sum + site.links, 0);
    for (const { label, item, repo, remaining, horizon } of sites) {
      if (!remaining || !item || horizon || !["support", "outside"].includes(label)) continue;
      const entry = output.support.get(item) ?? { inside: 0, outside: 0, repos: new Set() };
      entry[label === "outside" ? "outside" : "inside"] += scale * count * remaining / reviewedLinks;
      entry.repos.add(repo);
      output.support.set(item, entry);
    }
  }
  const overlapping = new Set(baseline.filter(finished).flatMap((row) =>
    (row.reviewOverlap ?? []).map((pair) => JSON.stringify(pair))));
  for (const pair of overlapping) {
    const [a, b] = JSON.parse(pair).map((key) => stratumVariances.get(key));
    if (!a || !b) continue;
    for (const category of Object.keys(variance)) {
      // Shared source-site ranks can correlate the two strata. Bound their
      // covariance instead of treating those strata as independent.
      variance[category] += 2 * Math.sqrt((a[category] ?? 0) * (b[category] ?? 0));
    }
  }
  const covered = measured.resolved + measured.symbol;
  output.closedCoverage = ratio(covered + output.closed, measured.total);
  output.closedUpper = ratio(covered + measured.ambiguous, measured.total);
  const fixedLoss = output.dynamic + output.intrinsic + proven("whole-unit") + proven("intrinsic");
  output.dependency += proven("dependency");
  output.ceiling = ratio(measured.total - fixedLoss - output.dependency, measured.total);
  output.ceilingWithMetadata = ratio(measured.total - fixedLoss, measured.total);
  output.unexplained = ratio(output.unknownUnresolved, output.insideOrUnknownUnresolved);
  output.intervals = Object.fromEntries(Object.entries(variance).map(([category, value]) => {
    const count = output[category], radius = 1.96 * Math.sqrt(value);
    return [category, [Math.max(0, count - radius - tails[category].lower),
      Math.min(measured.total - covered, count + radius + tails[category].upper)]];
  }));
  return output;
}

export function completion(repos, baseline) {
  const before = new Map(baseline.map((repo) => [repo.id, repo]));
  const lines = ["## A. All 60 finish", "",
    `**${repos.filter(finished).length} of ${repos.length} finished.**`, ""];
  for (const repo of repos.filter((row) => !finished(row) || !finished(before.get(row.id) ?? row))) {
    const attempt = finished(repo) ? before.get(repo.id) : repo;
    const progress = attempt.outcome === "wall-limit" ? attempt.failure?.lastProgress ?? "" : "";
    const profiledSerde = attempt.id === "serde-rs/serde" && attempt === before.get(repo.id) && attempt.outcome === "wall-limit";
    const cause = attempt.outcome === "killed-for-memory" ? "Node heap exhausted"
      : profiledSerde ? "Rust resolution stalled in recursive scope and use lookups"
        : /^graph analyze rust: (\d+)\/\1$/.test(progress) ? "Wall limit after Rust analysis completed"
        : progress.startsWith("graph analyze rust") ? "Rust analysis stalled at the wall limit"
        : progress.startsWith("graph resolve rust") ? "Rust resolution stalled at the wall limit" : attempt.outcome;
    lines.push(`- [${finished(repo) ? "x" : " "}] ${repo.id} · ${cause} · ${finished(repo) ? "finished" : "open"}`);
  }
  return lines;
}
