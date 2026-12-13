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
export function* unmatchedFindingIndices(left: Report, right: Report) {
  const key = (d: Report["diagnostics"][number]) =>
    JSON.stringify([d.span.file, d.code, d.message]);
  const counts = new Map<string, number>();
  for (const d of right.diagnostics) {
    const k = key(d);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const [index, d] of left.diagnostics.entries()) {
    const k = key(d),
      n = counts.get(k) ?? 0;
    if (n) counts.set(k, n - 1);
    else yield index;
  }
}

export function compareFindings(current: Report, previous: Report) {
  const difference = (left: Report, right: Report) =>
    Array.from(
      unmatchedFindingIndices(left, right),
      (i) => left.diagnostics[i]!,
    );
  return {
    added: difference(current, previous),
    notReported: difference(previous, current),
  };
}
export function compareSourceFiles(current: Report, previous: Report) {
  const before = new Map(previous.snapshot.files.map((f) => [f.file, f.hash])),
    after = new Map(current.snapshot.files.map((f) => [f.file, f.hash]));
  const changedFiles = [...new Set([...before.keys(), ...after.keys()])].filter(
    (file) => before.get(file) !== after.get(file),
  );
  return { before, after, changedFiles };
}
export function compareReportContext(
  current: Report,
  previous: Report,
  { changedFiles } = compareSourceFiles(current, previous),
) {
  const previousIds = new Set(previous.results.map((r) => r.propertyId));
  const common = new Set(
    current.results
      .filter((r) => previousIds.has(r.propertyId))
      .map((r) => r.propertyId),
  );
  const scopes = (report: Report) =>
    report.results
      .filter((r) => common.has(r.propertyId))
      .map((r) => ({
        id: r.propertyId,
        bounds: r.scope.bounds,
        seed: r.scope.seed,
        assumptions: [...r.assumptions].sort(),
        versions: r.toolVersions,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  return {
    scopeChanged: stable(scopes(current)) !== stable(scopes(previous)),
    changedFiles,
    hasIncomplete:
      current.session.state !== "Completed" ||
      previous.session.state !== "Completed" ||
      current.results.some((r) => r.completion !== "complete") ||
      previous.results.some((r) => r.completion !== "complete"),
    requestChanged: current.session.requested !== previous.session.requested,
    coverageChanged:
      stable(current.snapshot.files.map((f) => f.file).sort()) !==
      stable(previous.snapshot.files.map((f) => f.file).sort()),
  };
}
