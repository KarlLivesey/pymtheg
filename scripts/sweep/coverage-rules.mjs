// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { workspaceEntryMissing } from "./coverage-rules-language.mjs";

export { externalEvidenceKinds, externalGapKinds, externalIdentity, libraryModuleLinks, libraryModuleRow, mergedGlobalLevel2, storedLibraryIdentity } from "./coverage-rules-identity.mjs";
export { classify, goImports, packageName, rustImports, rustPreludeMacros, rustPreludeTypes, tsBindings, workspaceEntryMissing } from "./coverage-rules-language.mjs";

export const modules = ["go", "rust", "typescript"];
export const scopes = ["source", "bundle", "broken-fixture", "template"];
// "library": a stored library target (graph schema 4); the link is proven outside.
export const outcomes = ["resolved", "ambiguous", "unresolved", "library"];
export const dispositions = ["eligible", "outside", "inside", "unclassified"];
export const columns = ["module", "kind", "outcome", "reason", "uncertainty", "scope", "disposition", "count", "blocked",
  "externalLevel", "externalEvidence", "externalGap", "assumed"];
export const sampleSeed = 0x7c8a59bd2e41;
export const sampleSize = (stratum) => ["go:empty", "rust:empty", "rust:receiver", "typescript:no-symbol"].includes(stratum) ? 96 : 32;

export const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;

export function workspaceNames(manifests, pnpmFiles) {
  const roots = [];
  for (const [path, doc] of manifests) {
    const patterns = Array.isArray(doc?.workspaces) ? doc.workspaces : doc?.workspaces?.packages;
    if (Array.isArray(patterns)) roots.push([posix.dirname(path), patterns.filter((pattern) => typeof pattern === "string")]);
  }
  for (const [path, text] of pnpmFiles) {
    const section = /^packages:\s*\n((?:[ \t]+[^\n]*\n?)*)/m.exec(text)?.[1] ?? "";
    const patterns = [...section.matchAll(/^[ \t]*-[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|([^#\n]+))/gm)]
      .map((match) => (match[1] ?? match[2] ?? match[3]).trim());
    roots.push([posix.dirname(path), patterns]);
  }
  const names = new Set();
  for (const [path, doc] of manifests) for (const [root, patterns] of roots) {
    if (typeof doc?.name !== "string") continue;
    const relative = posix.relative(root, posix.dirname(path));
    if (!relative || relative === ".." || relative.startsWith("../")) continue;
    const matches = (pattern) => posix.matchesGlob(relative, pattern.replace(/^\.\//, "").replace(/\/$/, ""));
    if (patterns.some((pattern) => !pattern.startsWith("!") && matches(pattern)) &&
        !patterns.some((pattern) => pattern.startsWith("!") && matches(pattern.slice(1)))) names.add(doc.name);
  }
  return names;
}

const knownInvalidGo = new Set([
  "cmd/fiximports/testdata/src/old.com/bad/bad.go", "go/analysis/passes/copylock/testdata/src/a/newexpr_go126.go",
  "go/analysis/passes/modernize/testdata/src/newexpr/newexpr_go128.go", "go/loader/testdata/badpkgdecl.go",
  "go/ssa/interp/testdata/complit_go128.go", "gopls/internal/analysis/fillswitch/testdata/src/a/a.go",
  "gopls/internal/analysis/ptrtoerror/testdata/src/f/f.go",
  ...["extra/geez/help.go", "extra/v2/geez/help.go", "extra/v2/me.go", "extra/yo.go", "tempmod/main.go",
    "what@v1.0.0/main.go", "what@v1.1.0/main.go"].map((file) => `internal/packagestest/testdata/groups/two/modules/example.com/${file}`),
]);
export const rustTaint = (reason, uncertainty) => [reason, uncertainty].some((value) =>
  value?.split(/;\s*/).includes("failed-file-unseen-declarations"));

/** A minified bundle, told by its own text in any folder: most of it is on
 * lines of 900 or more characters. One long line in hand-written code is not. */
export function minified(text) {
  let long = 0;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    if (end - start >= 900) long += end - start;
    start = end + 1;
  }
  return long * 2 > text.length;
}

export function sourceScope(repo, file, text) {
  if (repo === "golang/tools" && knownInvalidGo.has(file)) return "broken-fixture";
  if (/\.(?:m?js|cjs)$/.test(file) && (/\.min\./.test(file) || minified(text) ||
      repo === "pocketbase/pocketbase" && file.startsWith("ui/dist/"))) {
    return "bundle";
  }
  if ((repo === "tauri-apps/tauri" && file.includes("/templates/") && /\{\{/.test(text)) ||
      (repo === "rust-lang/mdBook" && /(?:^|\/)example\.rs$/.test(file) && /^#(?: |$)/m.test(text))) return "template";
  if (/(?:^|\/)(?:tests?|__tests__|fixtures|testdata|assets|playground)\//.test(file) &&
      /(?:syntax[-_ ]?error|unparsable|list-parse-error|badpkgdecl|\/bad\/bad\.go|tsconfig-json-load-error\/has-error)/i.test(file)) {
    return "broken-fixture";
  }
  return "source";
}

export function failedFamily(scope, reason, module, source = "") {
  if (scope === "broken-fixture" || scope === "template") return scope;
  if (/Unreadable package manifest/.test(reason) && reason.includes("\ufeff")) return "manifest-bom";
  if (/TypeScript config .* (extends|is unreadable)|^Unreadable TypeScript config/.test(reason)) return "tsconfig";
  if (module === "rust" && /^(?:line \d|Syntax error)/.test(reason)) {
    if (reason.includes("unexpected `!`") && /\bstr!\s*\[\s*\[/.test(source)) return "rust-snapshot-macro";
    if (reason.includes("unexpected `#[rustfmt::skip]`") || reason.includes("unexpected `|`") && /\|\s*#\[/.test(source)) return "rust-parameter-attribute";
    return "rust-grammar";
  }
  if (module === "go" && /syntax error|unexpected/.test(reason)) return "go-grammar";
  return "other-failed-file";
}

export function sampleStratum(link, disposition) {
  if (disposition === "outside" || link.resolution === "resolved") return null;
  if (link.resolution === "ambiguous") return `${link.module}:ambiguous`;
  if (link.module === "rust" && rustTaint(link.data?.reason, link.data?.uncertainty)) return "rust:failed-file-taint";
  const reason = link.data?.reason ?? link.data?.uncertainty ?? "";
  if (link.module === "rust" && /receiver-type-unverified/.test(reason)) return "rust:receiver";
  if (link.module === "rust" && /opaque-item-may-shadow-name/.test(reason)) return "rust:opaque-declaration";
  if (link.module === "rust" && /path-type-unverified|namespace-binding-unverified/.test(reason)) return "rust:path-or-namespace";
  if (link.module === "typescript" && workspaceEntryMissing(reason)) return "typescript:external-package";
  if (link.module === "typescript" && ["no-symbol", "local", "external-package", "incomplete-config", "external", "missing-module"].includes(reason)) {
    return `typescript:${reason}`;
  }
  if (link.module === "go" && reason === "invalid-code") return "go:invalid-code";
  return `${link.module}:${reason ? "other" : "empty"}`;
}

export function reviewBucket(stratum, scope, disposition) {
  return `${stratum}:${scope}:${disposition}`;
}

export function reviewPopulation(repos) {
  const population = new Map();
  for (const repo of repos) {
    if (repo.outcome !== "finished") continue;
    for (const [module, , resolution, reason, uncertainty, scope, disposition, count, , level] of repo.breakdown) {
      if (level != null) continue;
      const stratum = sampleStratum({ module, resolution, data: { reason, uncertainty } }, disposition);
      if (!stratum) continue;
      const key = reviewBucket(stratum, scope, disposition);
      population.set(key, (population.get(key) ?? 0) + count);
    }
  }
  return population;
}

export function reviewQuotas(repos) {
  const population = reviewPopulation(repos);
  return new Map(modules.flatMap((module) => {
    const rows = [...population].filter(([key]) => key.startsWith(`${module}:`));
    const total = rows.reduce((sum, [, count]) => sum + count, 0);
    return rows.map(([key, count]) => [key, Math.min(count, Math.max(count < 100 ? 1 : 6, Math.round(420 * count / total)))]);
  }));
}

export function sampleKey(repo, link) {
  // Project IDs in the store can change between checkouts. Rank source sites
  // using their pinned file and span, independent of that ID and worker order.
  return createHash("sha256").update(JSON.stringify([
    sampleSeed, repo.id, repo.commit, link.module, link.kind, link.file,
    link.range?.start, link.range?.end, link.targetName, link.origin,
  ])).digest("hex");
}

export function repositoryScore(rows, filter = () => true) {
  const counts = { resolved: 0, ambiguous: 0, inside: 0, outside: 0, unclassified: 0 };
  for (const [module, kind, outcome, , , scope, disposition, count] of rows) {
    if (filter(module, scope, kind)) counts[outcome === "unresolved" || outcome === "library" ? disposition : outcome] += count;
  }
  const eligible = counts.resolved + counts.ambiguous + counts.inside + counts.unclassified;
  const total = eligible + counts.outside;
  return { ...counts, eligible, total, adjusted: eligible ? counts.resolved / eligible : null, raw: total ? counts.resolved / total : null };
}

/**
 * Each stored resolution class of a breakdown against the CLI's counts, one
 * class at a time. A 0.1.0 CLI reports no library count: schema 3 has none.
 */
export function storedTotalsAgree(rows, counts) {
  const stored = Object.fromEntries(outcomes.map((outcome) => [outcome, 0]));
  for (const row of rows) stored[row[2]] += row[7];
  const total = Object.values(stored).reduce((sum, count) => sum + count, 0);
  // Graph schema 5 has no candidate sets: its CLI reports no `ambiguous`.
  const ambiguous = counts.ambiguous ?? 0;
  return total === counts.links && stored.ambiguous === ambiguous &&
    stored.unresolved === counts.unresolved && stored.library === (counts.library ?? 0) &&
    stored.resolved === counts.links - ambiguous - counts.unresolved - (counts.library ?? 0);
}

export function libraryScore(rows, filter = () => true) {
  const score = repositoryScore(rows, filter);
  const levels = [0, 0, 0];
  const gaps = new Map();
  let assumed = 0;
  let assumedLevel2 = 0;
  for (const [module, kind, outcome, , , scope, , count, , level, , gap, usesAssumption] of rows) {
    if (!filter(module, scope, kind)) continue;
    if (usesAssumption && (outcome === "resolved" || outcome === "library")) {
      assumed += count;
      if (outcome === "resolved" || level === 2) assumedLevel2 += count;
    }
    if (level == null) continue;
    levels[level] += count;
    if (gap) gaps.set(gap, (gaps.get(gap) ?? 0) + count);
  }
  const [neither, unitOnly, symbol] = levels;
  const identifiedUnit = unitOnly + symbol;
  const provenOutside = neither + identifiedUnit;
  const strictDenominator = score.total - provenOutside;
  return {
    ...score, neither, unitOnly, symbol, identifiedUnit, provenOutside, gaps, assumed, assumedLevel2,
    adjusted: strictDenominator ? score.resolved / strictDenominator : null,
    level1: score.total ? (score.resolved + identifiedUnit) / score.total : null,
    level2: score.total ? (score.resolved + symbol) / score.total : null,
    level2WithoutAssumptions: score.total ? (score.resolved + symbol - assumedLevel2) / score.total : null,
  };
}
