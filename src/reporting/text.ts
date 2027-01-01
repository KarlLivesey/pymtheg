// SPDX-License-Identifier: MIT
/** The CLI's text view. The JSON report keeps every finding and scope. */
import { relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Snapshot } from "../language/project.js";
import type { Finding } from "../shared/finding.js";
import { json, type Span } from "../shared/identity.js";
import type { AnalysisResult, Report } from "./report.js";
import {
  isSaidToHold,
  limitSentence,
  looksNotAt,
  outcomeWords,
  takesAllInReach,
  takenLines,
  takesForGranted,
} from "./taken-sentence.js";
import { isStop, notKnown, openLines } from "./open-sentence.js";
import { findingKey } from "./finding-traces.js";
import { isBehaviourSearch } from "./status.js";

export function location(snapshot: Snapshot, s: Span): string {
  const src = snapshot.sources.find((x) => x.file === s.file);
  if (!src) return s.file;
  let lo = 0,
    hi = src.lines.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (src.lines[mid]! <= s.start) lo = mid;
    else hi = mid;
  }
  return `${s.file}:${lo + 1}:${s.start - src.lines[lo]! + 1}`;
}
type SampledEvent = { name: string; transitionsTaken: number };

function sampledEventSummary(events: SampledEvent[]): string {
  const limit = 5;
  const label = (e: SampledEvent) =>
    `${e.name} (${e.transitionsTaken || "unobserved"})`;
  if (events.length <= limit) return events.map(label).join(", ");

  // Count the whole list, but only keep enough names to fill the preview.
  const missed: SampledEvent[] = [];
  const seen: SampledEvent[] = [];
  let unobserved = 0;
  for (const event of events) {
    if (!event.transitionsTaken) unobserved++;
    const group = event.transitionsTaken ? seen : missed;
    if (group.length < limit) group.push(event);
  }
  const preview = missed.concat(seen).slice(0, limit).map(label).join(", ");
  return `${unobserved} of ${events.length} unobserved · ${preview} and ${events.length - limit} more in JSON`;
}

function derivation(r: AnalysisResult): string {
  const w = r.witnessOrDerivation;
  if (typeof w !== "object" || w === null) return "";
  // The fields the cost analysis and the behaviour backend record.
  const v = w as {
    classification?: string;
    expression?: string;
    metric?: string;
    maximum?: string | null;
    contributors?: unknown;
    events?: unknown;
    eventCoverage?: { name: string; shortestPath?: string[] | null }[];
    sampledEvents?: SampledEvent[];
    engine?: string;
    distinctStates?: number | null;
  };
  if (r.analysisKind === "cost")
    return `${v.classification}: ${v.expression} ${v.metric}${v.maximum === null ? "" : `; upper value ${v.maximum}`}${Array.isArray(v.contributors) ? "\n  contributors: " + v.contributors.join(", ") : ""}`;
  if (r.analysisKind === "behaviour") {
    if (
      Array.isArray(v.events) &&
      !v.events.length &&
      r.propertyId.endsWith("/deadlock-free")
    )
      return "source replay: initial state";
    if (Array.isArray(v.events))
      return (
        "source replay: " +
        v.events
          .map((e: unknown) =>
            typeof e === "object" && e !== null && "operation" in e
              ? String(e.operation)
              : "?",
          )
          .join(" -> ")
      );
    const covered = v.eventCoverage?.find((e) => e.shortestPath);
    const sampled = v.sampledEvents;
    return (
      (v.engine ?? "") +
      (v.distinctStates
        ? `; ${v.distinctStates} distinct state${v.distinctStates === 1 ? "" : "s"}`
        : "") +
      (sampled?.length
        ? "\n  Sampled events · " + sampledEventSummary(sampled)
        : "") +
      (covered?.shortestPath
        ? "\n  Shortest path to " +
          covered.name +
          ": " +
          covered.shortestPath.join(" -> ")
        : "")
    );
  }
  if (r.analysisKind === "feasibility") {
    const { entryWitness } = w as { entryWitness?: Record<string, unknown> };
    return entryWitness
      ? fitsWords(entryWitness)
      : json(w).trimEnd().replaceAll("\n", "\n  ");
  }
  return "";
}

/** "n = 1, on = true fits." */
function fitsWords(witness: Record<string, unknown>): string {
  const all = Object.entries(witness).map(
    ([name, value]) => `${name} = ${valueWords(value)}`,
  );
  return all.length ? `${all.join(", ")} fits.` : "Anything fits.";
}
const mostItems = 4;
function valueWords(value: unknown): string {
  if (typeof value === "string")
    return JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}…` : value);
  if (Array.isArray(value))
    return `[${value.slice(0, mostItems).map(valueWords).join(", ")}${
      value.length > mostItems ? `, … ${value.length} in all` : ""
    }]`;
  if (value && typeof value === "object") {
    if ("tag" in value) {
      const { tag, value: held } = value as { tag: string; value?: unknown };
      return held === null || held === undefined
        ? tag
        : `${tag}(${valueWords(held)})`;
    }
    const fields = "fields" in value ? (value.fields as object) : value;
    return `{ ${Object.entries(fields)
      .map(([name, held]) => `${name}: ${valueWords(held)}`)
      .join(", ")} }`;
  }
  return String(value);
}

function findingText(d: Finding, snapshot: Snapshot) {
  const lines = [
    `${location(snapshot, d.span)} ${d.severity} ${d.code}: ${d.message}`,
  ];
  if (d.path.length) lines.push("  path: " + d.path.join(" -> "));
  if (d.related.length) {
    const related = d.related.slice(0, 3).map((s) => location(snapshot, s));
    const more = d.related.length - related.length;
    lines.push(
      "  related: " +
        related.join(", ") +
        (more ? ` (and ${more} more in JSON)` : ""),
    );
  }
  return lines.join("\n");
}

const propertyName = (x: AnalysisResult) => x.propertyId.split("#").at(-1)!;

// Only combine identical findings that explain outstanding search results.
// Never fold witnesses or group different source spans into one location.
function searchReasons(results: AnalysisResult[]) {
  const groups = new Map<string, Set<AnalysisResult>>();
  for (const result of results) {
    if (!isBehaviourSearch(result) || !result.outstandingObligations.length)
      continue;
    for (const d of result.diagnostics) {
      if (!result.outstandingObligations.includes(d.message)) continue;
      const key = findingKey(d);
      const affected = groups.get(key) ?? new Set<AnalysisResult>();
      affected.add(result);
      groups.set(key, affected);
    }
  }
  return groups;
}

/** What is not known, and what to do; not what a finding above has said. */
function openText(
  { open = [], propertyId }: AnalysisResult,
  snapshot: Snapshot,
  root: string,
  said?: ReadonlySet<string>,
) {
  const lines = openLines(
    {
      propertyId,
      open: open.filter(({ what }) => !what || !said?.has(what)),
    },
    (span) => ({
      file: relative(root, span.file).replaceAll("\\", "/"),
      line: Number(location(snapshot, span).split(":").at(-2)),
    }),
  );
  return lines.length
    ? [
        `  ${notKnown}`,
        ...lines.map(({ says, nextStep, open: [one] }) => {
          // One that stops the check has its line in the sentence.
          const at =
            isStop(one!) || !one!.span
              ? ""
              : ` (${location(snapshot, one!.span)})`;
          return `    ${says}${at}${nextStep ? ` ${nextStep}` : ""}`;
        }),
      ]
    : [];
}
/** With the line that says it: one can look there, and change it. */
function takesText(x: AnalysisResult, snapshot: Snapshot) {
  if (!isSaidToHold(x)) return [];
  return [
    ...(x.takes?.length ? [`  ${takesForGranted}`] : []),
    ...takenLines(x.takes ?? []).map(({ says, taken }) => {
      // Of several declarations together, each has a line of its own elsewhere.
      const places = taken.every(({ of }) => of === taken[0]?.of)
        ? taken.flatMap(({ span }) => (span ? [location(snapshot, span)] : []))
        : [];
      return `    ${says}${places.length ? ` (${places.join(", ")})` : ""}`;
    }),
    ...(x.takesAll ? [`    ${takesAllInReach}`] : []),
    ...(x.limits?.length ? [`  ${looksNotAt}`] : []),
    ...(x.limits ?? []).map((one) => `    ${limitSentence(one)}`),
  ];
}
function scopeText(x: AnalysisResult) {
  const { bounds, seed } = x.scope;
  const lines: string[] = [];
  if (bounds) {
    const values = Object.entries(bounds).map(
      ([k, v]) => k + "=" + v.trimEnd(),
    );
    lines.push(
      "  scope: " + values.join(", ") + (seed ? "; seed=" + seed : ""),
    );
  }
  if (x.assumptions.length)
    lines.push("  assumptions: " + x.assumptions.join("; "));
  return lines;
}

// The backend attaches the same bounds and assumptions to each property.
// Compare before formatting, as an input domain can be large.
function sameScope(a: AnalysisResult, b: AnalysisResult) {
  return (
    a.analysisKind === "behaviour" &&
    b.analysisKind === "behaviour" &&
    isDeepStrictEqual(a.scope, b.scope) &&
    isDeepStrictEqual(a.assumptions, b.assumptions)
  );
}

const sameTaken = (a: AnalysisResult, b: AnalysisResult) =>
  isDeepStrictEqual([a.takes, a.limits], [b.takes, b.limits]);

export function renderText(
  r: Report,
  snapshot: Snapshot,
  /** The project's folder, from which another file is named. */
  root = process.cwd(),
): string {
  const lines: string[] = [];
  const reasons = searchReasons(r.results);
  const printed = new Set<string>();
  const explained = new Map<AnalysisResult, Set<string>>();
  for (const d of r.diagnostics) {
    const key = reasons.size ? findingKey(d) : "";
    const affected = reasons.get(key);
    if (affected && affected.size > 1) {
      if (printed.has(key)) continue;
      printed.add(key);
      lines.push(
        findingText(d, snapshot),
        "  affected: " + Array.from(affected, propertyName).join(", "),
      );
      for (const x of affected) {
        const messages = explained.get(x) ?? new Set<string>();
        messages.add(d.message);
        explained.set(x, messages);
      }
    } else lines.push(findingText(d, snapshot));
  }
  if (r.consumers?.diagnostics.length) {
    lines.push(
      `Related files: ${r.consumers.diagnostics.length} separate findings (excluded from selected-file status)`,
    );
    for (const d of r.consumers.diagnostics)
      lines.push(
        `${location(snapshot, d.span)} ${d.severity} ${d.code}: ${d.message}`,
      );
  }
  for (let start = 0; start < r.results.length; ) {
    const first = r.results[start]!;
    let end = start + 1;
    while (end < r.results.length && sameScope(first, r.results[end]!)) end++;
    const shared = end > start + 1;
    const scope = scopeText(first);
    if (shared && scope.length)
      lines.push(`Shared settings for ${end - start} properties`, ...scope);
    // Most often the same for all of them, as one search found them.
    const holds = shared && r.results.slice(start, end).find(isSaidToHold);
    if (holds) lines.push(...takesText(holds, snapshot));
    for (let i = start; i < end; i++) {
      const x = r.results[i]!;
      const outcome =
        x.outcome === "counterexample" && x.analysisKind !== "behaviour"
          ? "finding"
          : outcomeWords(x);
      const completion =
        x.method === "simulation" &&
        x.outcome === "no_counterexample" &&
        x.completion === "complete"
          ? "sampled, not exhaustive"
          : x.completion;
      lines.push(`${propertyName(x)}: ${outcome} (${x.method}, ${completion})`);
      const detail = derivation(x);
      if (detail) lines.push("  " + detail);
      if (!holds || !sameTaken(holds, x)) lines.push(...takesText(x, snapshot));
      if (!shared) lines.push(...scope);
      lines.push(...openText(x, snapshot, root, explained.get(x)));
    }
    start = end;
  }
  if (r.session.staleFiles.length)
    lines.push("STALE: " + r.session.staleFiles.join(", "));
  lines.push(
    `snapshot ${r.snapshot.id.slice(0, 12)}; ${r.results.length} scoped results`,
  );
  return lines.join("\n") + "\n";
}
