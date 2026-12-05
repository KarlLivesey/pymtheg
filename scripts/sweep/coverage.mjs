// SPDX-License-Identifier: MIT
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { schema as refreshSchema } from "./coverage-refresh-data.mjs";
import { catalogChanges, renderChanges, renderPlan as renderRefresh, runTables, scoreTable } from "./coverage-refresh-plan.mjs";
import { gunzipSync } from "node:zlib";
import { columns, externalEvidenceKinds, externalGapKinds, modules, reviewBucket, scopes } from "./coverage-rules.mjs";
import { compare, finished, installedCoverage } from "./coverage-estimate.mjs";
import { renderPlan, renderSampling, renderScore, updatePlan } from "./coverage-render.mjs";

export { aggregate, auditDesign, estimateCoverage, failedRustInfluence, installedCoverage, median, stratumShare } from "./coverage-estimate.mjs";

const schema = "pymtheg.sweep.coverage/v2";

const read = (path) => JSON.parse(path.endsWith(".gz") ? gunzipSync(readFileSync(path)) : readFileSync(path, "utf8"));

function merge(base, candidate) {
  const repos = new Map(base.repos.map((row) => [row.id, row]));
  for (const row of candidate.repos) {
    const previous = repos.get(row.id);
    if (!previous || row.commit !== previous.commit || row.language !== previous.language) {
      throw Error(`Candidate did not match the pinned corpus for ${row.id}`);
    }
    // A replacement without reference observations still has measured
    // counts. Its earlier source labels cannot establish a current bucket.
    repos.set(row.id, finished(row) ? { ...row, checks: row.checks ?? {} } : row);
  }
  return { ...candidate, repos: [...repos.values()].sort((a, b) => compare(a.id, b.id)) };
}

function checkResult(input) {
  const encoded = JSON.stringify(input.columns);
  if (input.schema !== schema ||
      (encoded !== JSON.stringify(columns) && encoded !== JSON.stringify(columns.slice(0, -1)))) {
    throw Error("Expected a coverage-export results file with v2 columns");
  }
  const ids = new Set();
  for (const repo of input.repos) {
    if (ids.has(repo.id) || !modules.includes(repo.language) || !/^[a-f0-9]{40}$/.test(repo.commit)) throw Error(`Invalid repository row for ${repo.id}`);
    if (finished(repo) && (!Array.isArray(repo.breakdown) || !repo.sourceFiles || !repo.reviewSites || !repo.failedSources)) throw Error(`Missing full breakdown for ${repo.id}`);
    for (const [module, , outcome, , , scope, disposition, count, blocked, level, encoding, gap, assumed] of repo.breakdown ?? []) {
      if (!modules.includes(module) || !scopes.includes(scope) || !Number.isSafeInteger(count) || count <= 0 ||
          !Number.isSafeInteger(blocked) || blocked < 0 || blocked > count ||
          (assumed !== undefined && typeof assumed !== "boolean") ||
          (level === null ? disposition === "outside" || encoding !== null || gap !== null :
            !["unresolved", "library"].includes(outcome) || ![0, 1, 2].includes(level) ||
            (level === 0 ? encoding !== null || outcome === "library" : !externalEvidenceKinds.includes(encoding)) ||
            (level === 2 ? gap !== null : !externalGapKinds.includes(gap))) ||
          (outcome === "unresolved" ? !["inside", "outside", "unclassified"].includes(disposition)
            : outcome === "library" ? disposition !== "outside"
              : !["resolved", "ambiguous"].includes(outcome) || disposition !== "eligible")) throw Error(`Invalid breakdown for ${repo.id}`);
    }
    ids.add(repo.id);
  }
  return input;
}

function validateCatalog(items, samples) {
  const catalog = new Map();
  for (const item of items) {
    if (catalog.has(item.id) || !modules.includes(item.module) || !["inside", "library", "both"].includes(item.kind) ||
        item.examples.length !== 2 ||
        item.exact && (item.module !== "rust" || item.exact !== "rust-taint" || item.family)) {
      throw Error(`Invalid support item ${item.id}`);
    }
    catalog.set(item.id, item);
  }
  const keys = new Set();
  for (const sample of samples) {
    const { item, stratum, scope, label, key, disposition, basis } = sample;
    const action = item && catalog.get(item);
    const identity = `${key}:${reviewBucket(stratum, scope, disposition)}`;
    const module = stratum.split(":")[0];
    if (keys.has(identity) || !basis || !modules.includes(module) || !scopes.includes(scope) ||
        !["eligible", "inside", "unclassified"].includes(disposition) || !["support", "outside", "dynamic", "unknown"].includes(label) ||
        (["support", "outside"].includes(label) ? action?.module !== module || action.family || action.representation ||
          action.kind === (label === "support" ? "library" : "inside") : item) ||
        !Array.isArray(sample.observations) || !sample.observations.length ||
        sample.closed && (label !== "dynamic" || !sample.candidateKey) ||
        sample.horizon && (label !== "outside" || !["dependency", "intrinsic"].includes(sample.horizon)) ||
        (stratum === "rust:failed-file-taint" && action && !action.exact)) throw Error(`Invalid sample label at ${sample.repo} ${sample.file}:${sample.line}`);
    keys.add(identity);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    results: { type: "string" }, base: { type: "string" }, scoreboard: { type: "string" }, plan: { type: "string" },
    "sampling-report": { type: "string" }, "rust-section": { type: "boolean" }, installed: { type: "string" },
    attempts: { type: "string" }, "item-changes": { type: "string" },
    items: { type: "string", default: "sweep/support-items.json" },
    samples: { type: "string", default: "evidence/sw-3/samples.json.gz" },
  } });
  if (!values.results) throw Error("Use --results FILE with an optional --base FILE, --scoreboard FILE or --plan FILE");
  const input = read(values.results);
  if (input.schema === refreshSchema) {
    if (values["rust-section"] || values.installed || values["sampling-report"]) throw Error("The fresh sweep renders all languages and modes together");
    const baseline = checkResult(read(values.base ?? "evidence/sw-3/breakdown.json.gz"));
    const pins = read("sweep/repos.json");
    const catalog = read("sweep/support-reasons.json");
    const legacy = read(values.items);
    const folder = /(?:^|\/)evidence\/([^/]+)\/[^/]+$/.exec(values.results.replaceAll("\\", "/"))?.[1];
    const document = renderRefresh(input, baseline, pins, catalog, legacy, folder);
    if (values.plan) writeFileSync(values.plan, document);
    if (values.scoreboard) writeFileSync(values.scoreboard, `${scoreTable(input.modes, baseline)}\n`);
    if (values.attempts) writeFileSync(values.attempts, runTables(input.modes));
    if (values["item-changes"]) writeFileSync(values["item-changes"], renderChanges(catalogChanges(input.modes, catalog, legacy)));
    if (!values.plan && !values.scoreboard && !values.attempts && !values["item-changes"]) process.stdout.write(document);
    return;
  }
  checkResult(input);
  const reference = values.base ? read(values.base) : input.comparisonBase;
  const base = reference ? checkResult(reference) : input;
  const isComparison = base !== input;
  const repos = isComparison ? merge(base, input).repos : input.repos;
  const { items } = read(values.items);
  const { samples } = read(values.samples);
  validateCatalog(items, samples);
  const installed = values.installed ? read(values.installed) : input.installedCoverage;
  const paired = installed ? installedCoverage(repos, checkResult(installed)) : undefined;
  const scoreboard = renderScore(repos, input, isComparison, base.repos, samples) + (paired?.table ?? "");
  if (values.scoreboard) writeFileSync(values.scoreboard, scoreboard);
  if (values.plan) {
    updatePlan(values.plan, renderPlan(repos, base.repos, items, samples, isComparison, paired), values["rust-section"]);
  }
  if (values["sampling-report"]) writeFileSync(values["sampling-report"], renderSampling(base.repos, samples));
  if (!values.scoreboard && !values.plan && !values["sampling-report"]) process.stdout.write(scoreboard);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
