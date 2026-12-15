// SPDX-License-Identifier: MIT
import { memo, useMemo, useRef, useState } from "react";
import {
  countEvidence,
  evidenceCounts,
} from "../../src/reporting/evidence-counts";
import type { AnalysisResult, Report } from "../../src/reporting/report";
import type { SymbolView } from "../../src/studio/protocol";
import { outcomeLabel, propertyLabel } from "../../src/reporting/status";
import { AnalysisList } from "./AnalysisList";
import { EvidenceItems } from "./EvidenceItems";
import { EventCoverage, type PathSource } from "./EventCoverage";
import { ProgressAssumptions } from "./ProgressAssumptions";
import { ReplayInputs, type ReplayRun } from "./ReplayInputs";
import { propertyOwnerId } from "./app-helpers";
import { narrowingSearch } from "./narrowing-search";
import { TraceLink, traceTargets } from "./TraceLink";
import type { useEvidenceSettings } from "./useAnalysisSelection";
import type { SourceLink } from "./useSnapshotLocation";

function firstMatch(items: string[], needle: string) {
  return needle
    ? items.findIndex((item) => item.toLowerCase().includes(needle))
    : -1;
}

// Search the recorded fields directly, without formatting every bounds panel.
function matchesScope({ scope, toolVersions }: AnalysisResult, needle: string) {
  const matches = (value: string) => value.toLowerCase().includes(needle);
  if (scope.seed && matches(`Seed: ${scope.seed}`)) return true;
  for (const name in scope.bounds)
    if (matches(name) || matches(scope.bounds[name]!)) return true;
  return Object.entries(toolVersions).some(([name, version]) =>
    matches(`${name} ${version}`),
  );
}

// A tab switch unmounts Evidence. Keep one order per immutable result list
// and let it go with the report when the run leaves History.
const prepared = new WeakMap<
  Report["results"],
  ReturnType<typeof prepareEvidence>
>();

function prepareEvidence(results: Report["results"], priorityId?: string) {
  const counts = evidenceCounts();
  for (const result of results) countEvidence(counts, result);
  const ordered = [...results].sort(
    (a, b) =>
      Number(b.propertyId === priorityId) -
        Number(a.propertyId === priorityId) ||
      Number(b.outcome === "counterexample") -
        Number(a.outcome === "counterexample") ||
      Number(a.completion === "complete") -
        Number(b.completion === "complete") ||
      a.propertyId.localeCompare(b.propertyId),
  );
  return {
    priorityId,
    ordered,
    counts: { ...counts, models: counts.models.size },
  };
}

function breakdown({ counts, ordered }: ReturnType<typeof prepareEvidence>) {
  const { byMethod, models, checks } = counts;
  function amount(n: number, name: string) {
    return n ? n + " " + name + (n === 1 ? "" : "s") : null;
  }
  const methods = [
    amount(byMethod.structural, "structural check"),
    amount(byMethod.abstract_interpretation, "abstract analysis result"),
    amount(byMethod.heuristic, "heuristic result"),
    amount(byMethod.finite_model_check, "verification result"),
    amount(byMethod.simulation, "simulation result"),
  ].filter(Boolean);
  const behaviour = [
    models > 0 && amount(models, "model") + " explored",
    amount(checks.assertionGroups, "assertion group"),
    amount(checks.otherFlowChecks, "flow check"),
    amount(checks.machineInvariants, "machine invariant"),
    amount(checks.eventuallyRules, "eventually rule"),
    amount(checks.stateDomainChecks, "state-domain check"),
    amount(checks.deadlockChecks, "deadlock check"),
    amount(checks.backendIssues, "backend issue"),
  ].filter(Boolean);
  const summary = (
    <p className="evidence-summary">
      <strong>{amount(ordered.length, "result")} in this run</strong> ·{" "}
      {methods.join(" · ")}
      {behaviour.length > 0 && (
        <>
          <br />
          {behaviour.join(" · ")}
        </>
      )}
    </p>
  );
  const choices = Object.entries(byMethod)
    .filter(([, count]) => count > 0)
    .map(([method]) => method);
  return { summary, choices };
}

export function EvidenceView({
  settings,
  trial,
  report,
  symbols,
  sourceLink,
  pathSource,
  priorityCheck,
  onVerifyEvent,
  onTrace,
  projectRoot,
}: {
  settings: ReturnType<typeof useEvidenceSettings>;
  trial: ReplayRun | undefined;
  report: Report | null;
  symbols: SymbolView[];
  sourceLink: SourceLink;
  pathSource: PathSource;
  priorityCheck: "deadlock-free" | "state-domains" | undefined;
  onVerifyEvent: ((name: string) => void) | undefined;
  onTrace: (propertyId: string) => void;
  projectRoot: string;
}) {
  const { query, setQuery, filter, setFilter, start, setStart } = settings;
  const searchRef = useRef<HTMLInputElement>(null);
  const needle = query.toLowerCase();
  const results = report?.results;
  const traces = traceTargets(results);
  const priorityId =
    priorityCheck && report?.session.entry
      ? report.session.entry + "/" + priorityCheck
      : undefined;
  const { ordered, breakdownByRun } = useMemo(() => {
    if (!results?.length) return { ordered: [], breakdownByRun: null };
    let entry = prepared.get(results);
    if (!entry || entry.priorityId !== priorityId) {
      entry = prepareEvidence(results, priorityId);
      prepared.set(results, entry);
    }
    return { ordered: entry.ordered, breakdownByRun: breakdown(entry) };
  }, [results, priorityId]);
  const { includeScope, setIncludeScope, method, setMethod } = settings;
  const eligible = useMemo(() => {
    if (filter === "all" && method === "all") return ordered;
    return ordered.filter(
      (r) =>
        (method === "all" || r.method === method) &&
        (filter === "all" ||
          (filter === "unresolved" && r.completion !== "complete") ||
          (filter === "problems" && r.outcome === "counterexample") ||
          (filter === "trace" && traces.has(r)) ||
          (filter === "finished" && r.completion === "complete")),
    );
  }, [ordered, filter, method, traces]);
  const search = useMemo(
    () =>
      narrowingSearch(eligible, (candidates, term) => {
        if (!term) return { rows: candidates, scopeMatches: null };
        const scopeMatches = includeScope ? new Set<AnalysisResult>() : null;
        const rows = candidates.filter((r) => {
          if (scopeMatches && matchesScope(r, term)) {
            scopeMatches.add(r);
            return true;
          }
          return `${r.propertyId} ${r.analysisKind} ${r.outstandingObligations.join(" ")} ${r.assumptions.join(" ")}`
            .toLowerCase()
            .includes(term);
        });
        return { rows, scopeMatches };
      }),
    [eligible, includeScope],
  );
  const { rows, scopeMatches } = search(needle);
  const owners = useMemo(() => {
    const byId = new Map<string, SymbolView | null>();
    for (const symbol of symbols)
      byId.set(symbol.id, byId.has(symbol.id) ? null : symbol);
    return byId;
  }, [symbols]);
  return (
    <>
      <div className="view-intro">
        <h2 title="Each claim keeps its method, scope, assumptions and unresolved work; a finished check is not a proof of the whole program.">
          Evidence
        </h2>
        {breakdownByRun?.summary}
        <details>
          <summary>What do the methods mean?</summary>
          <ul>
            <li>
              Structural checks inspect declared signatures, control flow and
              contracts.
            </li>
            <li>
              Conservative analysis can identify a possible risk that needs
              closer investigation.
            </li>
            <li>Simulation samples runs within its recorded limits.</li>
            <li>
              Finite checking explores the selected model. It does not cover
              larger or different models.
            </li>
          </ul>
        </details>
      </div>
      <div className="filter-bar evidence-filters">
        <input
          ref={searchRef}
          className="search"
          aria-label="Search evidence"
          placeholder="Search a component, assumption or unresolved decision…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Evidence status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">All checks</option>
          <option value="unresolved">Unresolved checks</option>
          <option value="problems">Counterexamples found</option>
          <option value="trace">With a trace</option>
          <option value="finished">Finished checks</option>
        </select>
        {breakdownByRun && breakdownByRun.choices.length > 1 && (
          <select
            aria-label="Evidence method"
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="all">All methods</option>
            {breakdownByRun.choices.map((key) => (
              <option key={key} value={key}>
                {key.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        )}
      </div>
      <label className="compare-toggle">
        <input
          type="checkbox"
          checked={includeScope}
          onChange={(e) => setIncludeScope(e.target.checked)}
        />
        Include bounds, seeds and tool versions in search
      </label>
      {(filter !== "all" || method !== "all" || needle) && (
        <p className="muted" role="status">
          {rows.length} matching {rows.length === 1 ? "check" : "checks"}
        </p>
      )}
      <AnalysisList
        label="Evidence pages"
        rows={rows}
        initialRow={start}
        onMove={setStart}
      >
        {(r) => {
          const span =
            r.diagnostics[0]?.span ??
            owners.get(propertyOwnerId(r.propertyId))?.span;
          const assumption = firstMatch(r.assumptions, needle);
          const matched = assumption >= 0 || !!scopeMatches?.has(r);
          return (
            <article className="evidence-card" key={r.propertyId}>
              <h3>{propertyLabel(r)}</h3>
              <div className="badge-row">
                <span
                  className={`badge ${r.completion !== "complete" ? "pending" : ""}`}
                >
                  {outcomeLabel(r)}
                </span>
                <span className="badge">{r.method.replaceAll("_", " ")}</span>
                {r.exhaustive === false && r.method === "simulation" && (
                  <span className="badge pending">sampled, not exhaustive</span>
                )}
                {traces.has(r) && <TraceLink result={r} onTrace={onTrace} />}
              </div>
              <EventCoverage
                events={settings.events}
                pathSource={pathSource}
                result={r}
                sourceLink={sourceLink}
                onVerifyEvent={onVerifyEvent}
                relatedSource={span && sourceLink(span, "Open related source")}
              />
              <ProgressAssumptions result={r} />
              <ReplayInputs
                result={r}
                trial={trial && { ...trial, owners }}
                root={projectRoot}
                sourceLink={sourceLink}
              />
              {r.outstandingObligations.length > 0 && (
                <>
                  <h4>Still to resolve</h4>
                  <EvidenceItems
                    key={needle}
                    kind="Obligations"
                    rows={r.outstandingObligations}
                    propertyId={r.propertyId}
                    projectRoot={projectRoot}
                    initialRow={firstMatch(r.outstandingObligations, needle)}
                  />
                </>
              )}
              <ScopeDetails
                key={matched ? needle : ""}
                matched={matched}
                result={r}
                assumption={assumption}
                projectRoot={projectRoot}
              />
            </article>
          );
        }}
      </AnalysisList>
      {!rows.length && ordered.length > 0 && (
        <div className="empty-state">
          <h3>No matching checks</h3>
          <button
            className="button"
            onClick={() => {
              settings.reset();
              searchRef.current?.focus();
            }}
          >
            Clear all filters
          </button>
        </div>
      )}
      {!ordered.length && (
        <div className="empty-state">
          <h3>{report ? "No checks in this report" : "No report yet"}</h3>
          <p>
            {report
              ? "Open Findings to review any issues recorded for this run."
              : "Run a check or import a report to inspect its evidence."}
          </p>
        </div>
      )}
    </>
  );
}

// A page can repeat large bounds on every card. Wait for the first expansion,
// then retain the assumptions page when the reader closes and reopens it.
const ScopeDetails = memo(function ScopeDetails({
  result,
  matched,
  assumption,
  projectRoot,
}: {
  result: AnalysisResult;
  matched: boolean;
  assumption: number;
  projectRoot: string;
}) {
  const [shown, setShown] = useState(matched);
  return (
    <details
      open={matched}
      onToggle={(event) => {
        if (event.currentTarget.open) setShown(true);
      }}
    >
      <summary>Scope, assumptions and provenance</summary>
      {shown && (
        <>
          <p>
            Snapshot <code>{result.scope.snapshotHash.slice(0, 12)}</code>
          </p>
          <pre>{JSON.stringify(result.scope.bounds ?? {}, null, 2)}</pre>
          {result.scope.seed && <p>Seed: {result.scope.seed}</p>}
          {result.assumptions.length > 0 && (
            <EvidenceItems
              kind="Assumptions"
              rows={result.assumptions}
              propertyId={result.propertyId}
              projectRoot={projectRoot}
              initialRow={assumption}
            />
          )}
          <p>
            {Object.entries(result.toolVersions)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ")}
          </p>
        </>
      )}
    </details>
  );
});
