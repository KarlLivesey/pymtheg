// SPDX-License-Identifier: MIT
import { costMaximum } from "../reporting/compare.js";
import type { AnalysisResult } from "../reporting/report.js";
import {
  isSaidToHold,
  limitSentence,
  looksNotAt,
  standsWords,
  takenLines,
  takenSentence,
  takesAllInReach,
  takesForGranted,
} from "../reporting/taken-sentence.js";
import { traceSummary } from "../reporting/trace.js";
import { capital } from "../shared/project-sentence.js";
import { pathLocations } from "../reporting/recorded-events.js";
import { isSpan, object } from "../shared/guards.js";
import { json, type Span } from "../shared/identity.js";
import {
  agentSource,
  replayOutput,
  sourceExamples,
  withLocation,
} from "./identities.js";
import { agentLimits } from "./limits.js";
import { runCounts } from "./run-counts.js";
import { eventLocation } from "./run-source.js";
import type { AgentRun } from "./workspace.js";
import type { Open } from "../shared/open.js";
import { notKnown, openLines } from "../reporting/open-sentence.js";
import type { Taken } from "../shared/taken.js";

export const evidenceSections = [
  "property_index",
  "assumptions",
  "takes",
  "obligations",
  "open",
  "budget_checks",
  "event_coverage",
  "event_path",
  "sampled_events",
  "replay_examples",
] as const;
type EvidenceSection = (typeof evidenceSections)[number];

export function isEvidenceSection(section: string): section is EvidenceSection {
  return evidenceSections.some((name) => name === section);
}

export function isEventEvidence(section: string) {
  return (
    section === "event_path" ||
    section === "event_coverage" ||
    section === "sampled_events"
  );
}

// Published result lists and property IDs are immutable. Reuse one unique
// selection across pages without building an index of the whole report.
const lastSelection = new WeakMap<
  AnalysisResult[],
  { root: string; propertyId: string; result: AnalysisResult }
>();

export function selectProperties(
  root: string,
  results: AnalysisResult[],
  propertyId: string | undefined,
) {
  if (propertyId === undefined) return results;
  const previous = lastSelection.get(results);
  if (previous?.root === root && previous.propertyId === propertyId)
    return [previous.result];
  const matches = results.filter(
    (r) =>
      agentSource(root, r.propertyId) === propertyId ||
      r.propertyId === propertyId,
  );
  if (!matches.length) throw Error("Property does not belong to this run");
  if (matches.length === 1)
    lastSelection.set(results, { root, propertyId, result: matches[0]! });
  return matches;
}

export function uniqueProperty(
  root: string,
  run: AgentRun,
  propertyId: string,
) {
  const matches = selectProperties(root, run.report.results, propertyId);
  const property = matches[0];
  if (!property || matches.length !== 1)
    throw Error("Choose a unique property from property_index.");
  return property;
}

function budgetChecks(result: AnalysisResult): readonly unknown[] {
  const work = result.witnessOrDerivation;
  return result.analysisKind === "cost" &&
    work &&
    typeof work === "object" &&
    "budgetChecks" in work &&
    Array.isArray(work.budgetChecks)
    ? work.budgetChecks
    : [];
}

export function replayExamples(result: AnalysisResult) {
  return result.outcome === "counterexample" &&
    result.witnessValidation === "source_replayed"
    ? sourceExamples(result.witnessOrDerivation)
    : [];
}

export function replayExample(property: AnalysisResult, index: number) {
  const example = replayExamples(property)[index];
  if (example === undefined)
    throw Error("Index is outside the recorded replay examples.");
  return example;
}

function recordedEvents(
  result: AnalysisResult,
  key: "eventCoverage" | "sampledEvents",
): readonly unknown[] | undefined {
  const data = result.witnessOrDerivation;
  return result.analysisKind === "behaviour" &&
    object(data) &&
    Array.isArray(data[key])
    ? data[key]
    : undefined;
}

// Published coverage rows are immutable. Share the lookup across summaries,
// page totals and individual steps, including when no path was recorded.
const eventPaths = new WeakMap<
  readonly unknown[],
  ReturnType<typeof recordedPath>
>();

function eventPath(result: AnalysisResult) {
  if (result.completion !== "complete" || !result.exhaustive) return;
  const rows = recordedEvents(result, "eventCoverage");
  if (!rows) return;
  if (!eventPaths.has(rows)) eventPaths.set(rows, recordedPath(rows));
  return eventPaths.get(rows);
}

// Only the required declaration has a path. A complete search records null
// for an unreachable event. Missing evidence cannot establish either result.
function recordedPath(rows: readonly unknown[]) {
  const event = rows.find((row) => object(row) && "shortestPath" in row);
  if (!object(event)) return;
  const steps = event.shortestPath;
  if (steps === null) return null;
  if (!Array.isArray(steps)) return;
  return { entries: steps, spanAt: pathLocations(rows, event) };
}

export function requiredEvent(results: AnalysisResult[], name: string) {
  for (const result of results) {
    const path = eventPath(result);
    if (path === null) return { name, status: "never_enabled" };
    if (path)
      return {
        name,
        status: "reached",
        shortestPathLength: path.entries.length,
      };
  }
  return { name, status: "unresolved" };
}

// A replayed deadlock remains evidence if a later branch hits a search limit.
// Only an exhaustive search can establish freedom from deadlock.
export function deadlockCheck(
  root: string,
  result: AnalysisResult | undefined,
) {
  if (!result) return { status: "unresolved" };
  const propertyId = agentSource(root, result.propertyId);
  if (
    result.method === "finite_model_check" &&
    result.completion === "complete"
  ) {
    const trace = traceSummary(result);
    if (trace?.stops && result.witnessValidation === "source_replayed")
      return {
        propertyId,
        status: "deadlock",
        shortestPathLength: trace.total - 1,
      };
    if (result.exhaustive && result.outcome === "no_counterexample")
      return { propertyId, status: "passed" };
  }
  return { propertyId, status: "unresolved" };
}

function eventOutput(
  root: string,
  entry: unknown,
  locate: ReturnType<typeof eventLocation>,
) {
  if (!object(entry)) return entry;
  const event = { ...entry };
  delete event.shortestPath;
  delete event.shortestPathRows;
  const span = isSpan(event.span) && locate(event.span);
  if (!span) return withLocation(root, event, "span");
  event.span = span;
  return event;
}

function propertySummary(
  root: string,
  r: AnalysisResult,
  locate: ReturnType<typeof eventLocation>,
) {
  const work = r.witnessOrDerivation;
  const events = recordedEvents(r, "eventCoverage");
  return {
    propertyId: agentSource(root, r.propertyId),
    analysisKind: r.analysisKind,
    method: r.method,
    outcome: r.outcome,
    completion: r.completion,
    exhaustive: r.exhaustive,
    witnessValidation: r.witnessValidation,
    trace: traceSummary(r),
    replayExampleCount: replayExamples(r).length || undefined,
    eventCoverageCount: events?.length,
    sampledEventCount: recordedEvents(r, "sampledEvents")?.length,
    neverEnabledCount: events
      ? r.diagnostics.reduce((n, d) => n + Number(d.code === "B019"), 0)
      : undefined,
    assumptionCount: r.assumptions.length,
    // What an agent tells a person: no "established" without it, and why
    // something is not known.
    says: saidOf(r) ?? openOf(r, locate),
    obligationCount: r.outstandingObligations.length,
    ...(r.analysisKind === "cost"
      ? {
          metric:
            work &&
            typeof work === "object" &&
            "metric" in work &&
            typeof work.metric === "string"
              ? work.metric
              : null,
          maximum: costMaximum(r)?.toString() ?? null,
          budgetCheckCount: budgetChecks(r).length,
        }
      : {}),
  };
}

const takenOutput = (
  root: string,
  taken: Taken,
  locate: ReturnType<typeof eventLocation>,
) => ({
  says: takenSentence(taken),
  kind: taken.kind,
  ...(taken.of !== undefined && { of: agentSource(root, taken.of) }),
  ...(taken.what !== undefined && { what: taken.what }),
  ...(taken.ends && { ends: taken.ends }),
  ...(taken.effects && { effects: taken.effects }),
  ...(taken.amount !== undefined && {
    ...{ amount: taken.amount, quality: taken.quality },
  }),
  ...(taken.span && { span: locate(taken.span) }),
});

/** One cause by itself: what is not known, and what to do. */
function wordsOf(
  { propertyId }: AnalysisResult,
  one: Open,
  locate: ReturnType<typeof eventLocation>,
): string {
  const [line] = openLines({ propertyId, open: [one] }, locate);
  return line
    ? [line.says, line.nextStep].filter(Boolean).join(" ")
    : `There are ${one.atLeast ? "more than " : ""}${one.number} more.`;
}

function openOf(
  r: AnalysisResult,
  locate: ReturnType<typeof eventLocation>,
): string | undefined {
  const lines = openLines(r, locate);
  return lines.length
    ? [
        notKnown,
        ...lines.flatMap(({ says, nextStep }) =>
          nextStep ? [says, nextStep] : [says],
        ),
      ].join(" ")
    : undefined;
}

/** So many lines are said with a property; the section "takes" has each thing. */
const mostLines = 6;
function saidOf(r: AnalysisResult): string | undefined {
  if (!isSaidToHold(r) || !(r.takes?.length || r.limits?.length))
    return undefined;
  const lines = takenLines(r.takes ?? []),
    more = lines.length - mostLines;
  return [
    `${capital(standsWords(r))}.`,
    ...(lines.length ? [takesForGranted] : []),
    ...lines.slice(0, mostLines).map(({ says }) => says),
    ...(r.takesAll ? [takesAllInReach] : []),
    ...(more > 0 ? [`And ${more} more: section takes.`] : []),
    ...(r.limits?.length ? [looksNotAt, ...r.limits.map(limitSentence)] : []),
  ].join(" ");
}

function entriesFor(
  result: AnalysisResult,
  section: Exclude<EvidenceSection, "property_index">,
): {
  entries: readonly unknown[];
  spanAt?: (index: number) => Span | undefined;
} {
  if (section === "event_path") return eventPath(result) ?? { entries: [] };
  return { entries: recordedEntries(result, section) };
}

function recordedEntries(
  result: AnalysisResult,
  section: Exclude<EvidenceSection, "property_index" | "event_path">,
) {
  switch (section) {
    case "replay_examples":
      return replayExamples(result);
    case "event_coverage":
      return recordedEvents(result, "eventCoverage") ?? [];
    case "sampled_events":
      return recordedEvents(result, "sampledEvents") ?? [];
    case "budget_checks":
      return budgetChecks(result);
    case "assumptions":
      return result.assumptions;
    case "takes":
      return result.takes ?? [];
    case "open":
      return result.open ?? [];
    case "obligations":
      return result.outstandingObligations;
  }
}

type PropertyFilter = {
  matches: (result: AnalysisResult) => boolean;
  total: number;
  position?: { index: number; offset: number };
};

// Published lists are immutable. Keep a count and one position per filter
// combination so following nextOffset never needs a list of matching rows.
const propertyFilters = new WeakMap<
  AnalysisResult[],
  Map<string, PropertyFilter>
>();

function propertyFilter(
  run: AgentRun,
  results: AnalysisResult[],
  method: AnalysisResult["method"] | undefined,
  traceOnly: boolean,
) {
  let filters = propertyFilters.get(results);
  if (!filters) {
    filters = new Map();
    propertyFilters.set(results, filters);
  }
  const key = `${method ?? ""}${traceOnly ? ":trace" : ""}`;
  const known = filters.get(key);
  if (known) return known;

  const matches = (r: AnalysisResult) =>
    (!method || r.method === method) && (!traceOnly || !!traceSummary(r));
  const total =
    method && !traceOnly && results === run.report.results
      ? runCounts(run.report).byMethod[method]
      : results.reduce((n, r) => n + Number(matches(r)), 0);
  const filter = { matches, total };
  filters.set(key, filter);
  return filter;
}

function* entriesFrom(
  root: string,
  run: AgentRun,
  results: AnalysisResult[],
  section: EvidenceSection,
  offset: number,
  filter?: PropertyFilter,
  search?: {
    name: string | undefined;
    zeroTransitionsOnly: boolean;
    position: number;
  },
) {
  const locate = eventLocation(root, run);
  if (section === "property_index" && filter) {
    const last = filter.position;
    const start =
      last && last.offset <= offset ? last : { index: 0, offset: 0 };
    let matched = start.offset;
    for (let index = start.index; index < results.length; index++) {
      const result = results[index]!;
      if (!filter.matches(result)) continue;
      if (matched >= offset) {
        // A byte-limited page can stop before accepting this very row.
        filter.position = { index, offset: matched };
        yield propertySummary(root, result, locate);
      }
      matched++;
    }
    return;
  }
  if (section === "property_index") {
    for (let i = offset; i < results.length; i++)
      yield propertySummary(root, results[i]!, locate);
    return;
  }
  let skip = offset;
  let position = offset;
  for (const result of results) {
    const { entries, spanAt } = entriesFor(result, section);
    if (skip >= entries.length) {
      skip -= entries.length;
      continue;
    }
    const propertyId = agentSource(root, result.propertyId);
    for (let index = skip; index < entries.length; index++) {
      const entry = entries[index];
      if (search) {
        search.position = position++;
        // Paths record expanded operations. Coverage counts declarations.
        if (section === "event_path") {
          if (entry !== search.name) continue;
        } else if (
          !object(entry) ||
          (search.name !== undefined && entry.name !== search.name) ||
          (search.zeroTransitionsOnly && entry.transitionsTaken !== 0)
        )
          continue;
      }
      if (section === "replay_examples")
        yield { propertyId, index, example: replayOutput(root, entry) };
      else if (section === "event_path") {
        const span = spanAt?.(index);
        yield {
          propertyId,
          index,
          operation: entry,
          span: span && locate(span),
        };
      } else if (section === "event_coverage" || section === "sampled_events")
        yield { propertyId, index, event: eventOutput(root, entry, locate) };
      else if (section === "budget_checks")
        yield {
          propertyId,
          index,
          outcome: result.outcome,
          witnessValidation: result.witnessValidation,
          check: entry,
        };
      else if (section === "open") {
        const { span, of, ...one } = entry as Open;
        yield {
          propertyId,
          index,
          says: wordsOf(result, entry as Open, locate),
          ...one,
          ...(of !== undefined && { of: agentSource(root, of) }),
          ...(span && { span: locate(span) }),
        };
      } else if (section === "takes")
        yield {
          propertyId,
          index,
          ...takenOutput(root, entry as Taken, locate),
        };
      else yield { propertyId, index, text: entry };
    }
    skip = 0;
  }
}

/** Count whole lists, but only materialize the requested entries. */
export function evidencePage(
  root: string,
  run: AgentRun,
  section: EvidenceSection,
  page: {
    propertyId?: string | undefined;
    offset: number;
    limit: number;
    analysisMethod?: AnalysisResult["method"] | undefined;
    traceOnly?: boolean | undefined;
    eventName?: string | undefined;
    zeroTransitionsOnly?: boolean | undefined;
  },
) {
  const {
    propertyId,
    offset,
    limit,
    analysisMethod,
    traceOnly = false,
    eventName,
    zeroTransitionsOnly = false,
  } = page;
  const results = selectProperties(root, run.report.results, propertyId);
  let filter: PropertyFilter | undefined;
  let total = results.length;
  if (section !== "property_index")
    total = results.reduce(
      (count, r) => count + entriesFor(r, section).entries.length,
      0,
    );
  else if (analysisMethod || traceOnly) {
    filter = propertyFilter(run, results, analysisMethod, traceOnly);
    total = filter.total;
    if (total === results.length) filter = undefined;
  }
  const items = [];
  // Leave room for the fixed-size run and paging metadata. Counting each
  // item in its own array also covers indentation in the final response.
  let remaining = agentLimits.responseBytes - 1024;
  // A filtered page resumes at the next matching entry, even across properties.
  const search =
    (eventName !== undefined || zeroTransitionsOnly) && isEventEvidence(section)
      ? { name: eventName, zeroTransitionsOnly, position: offset }
      : undefined;
  let nextOffset: number | null = null;
  const entries =
    offset < total
      ? entriesFrom(root, run, results, section, offset, filter, search)
      : [];
  for (const item of entries) {
    if (search && items.length === limit) {
      nextOffset = search.position;
      break;
    }
    remaining -= Buffer.byteLength(json({ items: [item] }));
    if (remaining < 0 && items.length) {
      nextOffset = search?.position ?? offset + items.length;
      break;
    }
    items.push(item);
    if (
      !search &&
      (items.length === limit || offset + items.length === total)
    ) {
      if (offset + items.length < total) nextOffset = offset + items.length;
      break;
    }
  }
  return {
    runId: run.id,
    snapshotId: run.report.snapshot.id,
    stale: run.report.session.staleFiles.length > 0,
    section,
    total,
    offset,
    items,
    nextOffset,
  };
}
