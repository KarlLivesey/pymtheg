// SPDX-License-Identifier: MIT
import type { AnalysisResult, Report } from "./report.js";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, fallback: string): string =>
  typeof v === "string" ? v : fallback;
const stable = (v: unknown): string =>
  JSON.stringify(v, (_, value: unknown) =>
    typeof value === "bigint"
      ? String(value)
      : object(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
          )
        : value,
  );
export function costMaximum(result: AnalysisResult) {
  const value = object(result.witnessOrDerivation)
    ? result.witnessOrDerivation.maximum
    : null;
  return typeof value === "bigint"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? BigInt(value)
      : null;
}
export function compareCost(current: AnalysisResult, previous: AnalysisResult) {
  const a = object(current.witnessOrDerivation)
      ? current.witnessOrDerivation
      : {},
    b = object(previous.witnessOrDerivation)
      ? previous.witnessOrDerivation
      : {};
  const reasons: string[] = [];
  if (current.propertyId !== previous.propertyId)
    reasons.push("Different properties");
  if (current.completion !== "complete" || previous.completion !== "complete")
    reasons.push("One or both work estimates are incomplete");
  if (a.metric !== b.metric) reasons.push("Different work units");
  if (stable(a.bounds) !== stable(b.bounds))
    reasons.push("Different input bounds");
  if (
    stable([...current.assumptions].sort()) !==
    stable([...previous.assumptions].sort())
  )
    reasons.push("Different cost assumptions");
  const av = costMaximum(current),
    bv = costMaximum(previous);
  if (av === null || bv === null)
    reasons.push("A numeric work bound is unavailable");
  return {
    comparable: reasons.length === 0,
    reasons,
    metric: text(a.metric, "work"),
    currentExpression: text(a.expression, "?"),
    previousExpression: text(b.expression, "?"),
    currentMaximum: av === null ? null : String(av),
    previousMaximum: bv === null ? null : String(bv),
    difference:
      reasons.length === 0 && av !== null && bv !== null
        ? String(av - bv)
        : null,
  };
}
/** Match in current report order. A missing estimate has no numeric difference. */
export function matchCosts(
  current: Report,
  previous: Report,
  pair?: (result: AnalysisResult, prior: AnalysisResult, index: number) => void,
  single?: (result: AnalysisResult, side: "current" | "previous") => void,
) {
  const unmatched = new Map<string, AnalysisResult>();
  for (const result of previous.results)
    if (result.analysisKind === "cost")
      unmatched.set(result.propertyId, result);
  let total = 0;
  let currentOnly = 0;
  for (const result of current.results) {
    if (result.analysisKind !== "cost") continue;
    const prior = unmatched.get(result.propertyId);
    if (!prior) {
      currentOnly++;
      single?.(result, "current");
      continue;
    }
    unmatched.delete(result.propertyId);
    pair?.(result, prior, total);
    total++;
  }
  if (single)
    for (const result of unmatched.values()) single(result, "previous");
  return { total, currentOnly, previousOnly: unmatched.size };
}

export function compareReports(current: Report, previous: Report) {
  return {
    ...compareReportContext(current, previous),
    ...compareFindings(current, previous),
  };
}
/** Match repeated findings in report order, keeping each unmatched source index. */
export function compareFindingIndices(current: Report, previous: Report) {
  if (!current.diagnostics.length || !previous.diagnostics.length)
    return {
      added: Array.from(current.diagnostics.keys()),
      notReported: Array.from(previous.diagnostics.keys()),
    };

  const key = (d: Report["diagnostics"][number]) =>
    JSON.stringify([d.span.file, d.code, d.message]);
  const counts = new Map<string, { total: number; matched: number }>();
  // Repeated findings share a counter. Keep the baseline order so we can
  // consume the earliest matches without building any keys a second time.
  const baseline = previous.diagnostics.map((d) => {
    const k = key(d);
    let group = counts.get(k);
    if (!group) {
      group = { total: 0, matched: 0 };
      counts.set(k, group);
    }
    group.total++;
    return group;
  });
  const added: number[] = [];
  const notReported: number[] = [];
  for (const [index, d] of current.diagnostics.entries()) {
    const group = counts.get(key(d));
    if (group && group.matched < group.total) group.matched++;
    else added.push(index);
  }
  for (const [index, group] of baseline.entries()) {
    if (group.matched) group.matched--;
    else notReported.push(index);
  }
  return { added, notReported };
}

export function compareFindings(current: Report, previous: Report) {
  const { added, notReported } = compareFindingIndices(current, previous);
  return {
    added: added.map((i) => current.diagnostics[i]!),
    notReported: notReported.map((i) => previous.diagnostics[i]!),
  };
}
function fileHashes(report: Report) {
  const hashes = new Map<string, string>();
  for (const { file, hash } of report.snapshot.files) hashes.set(file, hash);
  return hashes;
}

export function compareSourceFiles(current: Report, previous: Report) {
  const before = fileHashes(previous);
  const after = fileHashes(current);
  // Keep previous paths first, then new paths, in snapshot order.
  const changedFiles: string[] = [];
  for (const [file, hash] of before)
    if (after.get(file) !== hash) changedFiles.push(file);
  for (const file of after.keys())
    if (!before.has(file)) changedFiles.push(file);
  return { before, after, changedFiles };
}

function coverageChanged(
  current: Report,
  previous: Report,
  { before, after, changedFiles }: ReturnType<typeof compareSourceFiles>,
) {
  const a = current.snapshot.files;
  const b = previous.snapshot.files;
  if (a.length !== b.length || before.size !== after.size) return true;
  // A map loses the number of occurrences of a repeated path.
  if (a.length !== after.size)
    return !sameStrings(
      a.map((f) => f.file),
      b.map((f) => f.file),
    );
  return changedFiles.some((file) => !before.has(file) || !after.has(file));
}

// Bounds and tool versions are flat string records. Compare them in place
// instead of serialising every copy of a search's bounds into one string.
function sameFields(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

function sameStrings(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  if (a.every((value, i) => value === b[i])) return true;
  const sorted = [...b].sort();
  return [...a].sort().every((value, i) => value === sorted[i]);
}

function sharedResults(current: Report, previous: Report) {
  // Repeated runs often have the same properties in the same order.
  // Sorting both lists would preserve these pairs, including duplicates.
  const now = current.results;
  const before = previous.results;
  if (
    now.length === before.length &&
    now.every((result, i) => result.propertyId === before[i]!.propertyId)
  )
    return { now, before };

  const previousIds = new Set(previous.results.map((r) => r.propertyId));
  const common = new Set(
    current.results
      .filter((r) => previousIds.has(r.propertyId))
      .map((r) => r.propertyId),
  );
  const shared = (report: Report) =>
    report.results
      .filter((r) => common.has(r.propertyId))
      .sort((a, b) => a.propertyId.localeCompare(b.propertyId));
  return { now: shared(current), before: shared(previous) };
}

function scopesChanged(current: Report, previous: Report) {
  const { now, before } = sharedResults(current, previous);
  if (now.length !== before.length) return true;
  return now.some((result, i) => {
    const prior = before[i]!;
    return (
      result.propertyId !== prior.propertyId ||
      result.scope.seed !== prior.scope.seed ||
      !sameFields(result.scope.bounds, prior.scope.bounds) ||
      !sameFields(result.toolVersions, prior.toolVersions) ||
      !sameStrings(result.assumptions, prior.assumptions)
    );
  });
}

// A search shares its settings across properties. An imported report may
// have missing or conflicting digests, so don't pick one arbitrarily.
function settingsDigest(report: Report) {
  let digest: string | undefined;
  for (const result of report.results) {
    if (result.analysisKind !== "behaviour") continue;
    const value = result.scope.settingsDigest;
    if (!value || (digest && digest !== value)) return undefined;
    digest = value;
  }
  return digest;
}

function searchRun(report: Report) {
  return (
    report.session.requested === "verify" ||
    report.session.requested === "simulate"
  );
}

function digestsMatch(a: string | undefined, b: string | undefined) {
  return a && b ? a === b : null;
}

export function compareReportContext(
  current: Report,
  previous: Report,
  files = compareSourceFiles(current, previous),
) {
  return {
    sourceDigestsMatch: digestsMatch(
      current.snapshot.sourceDigest,
      previous.snapshot.sourceDigest,
    ),
    settingsDigestsMatch:
      searchRun(current) && searchRun(previous)
        ? digestsMatch(settingsDigest(current), settingsDigest(previous))
        : undefined,
    scopeChanged: scopesChanged(current, previous),
    changedFiles: files.changedFiles,
    hasIncomplete:
      current.session.state !== "Completed" ||
      previous.session.state !== "Completed" ||
      current.results.some((r) => r.completion !== "complete") ||
      previous.results.some((r) => r.completion !== "complete"),
    requestChanged: current.session.requested !== previous.session.requested,
    coverageChanged: coverageChanged(current, previous, files),
  };
}
