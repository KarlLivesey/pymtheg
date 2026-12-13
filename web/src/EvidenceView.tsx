// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import type { SymbolView } from "../../src/studio/protocol";
import type { Span } from "../../src/shared/identity";
import { outcomeLabel, propertyLabel } from "../../src/reporting/status";
import { AnalysisList } from "./AnalysisList";
import { EvidenceItems } from "./EvidenceItems";
import { ReplayInputs } from "./ReplayInputs";
import { propertyOwnerId } from "./app-helpers";
import { TraceLink, traceTargets } from "./TraceLink";
import type { useResultListSettings } from "./useAnalysisSelection";
import { useSnapshotLocation } from "./useSnapshotLocation";

function firstMatch(items: string[], needle: string) {
  return needle
    ? items.findIndex((item) => item.toLowerCase().includes(needle))
    : -1;
}

export function EvidenceView({
  settings,
  trialRunId,
  report,
  symbols,
  onJump,
  onTrace,
  projectRoot,
}: {
  settings: ReturnType<typeof useResultListSettings>;
  trialRunId: string | undefined;
  report: Report | null;
  symbols: SymbolView[];
  onJump: (span: Span) => void;
  onTrace: (propertyId: string) => void;
  projectRoot: string;
}) {
  const { query, setQuery, filter, setFilter, start, setStart } = settings;
  const needle = query.toLowerCase();
  const results = report?.results;
  const targets = useMemo(() => traceTargets(results), [results]);
  const ordered = useMemo(
    () =>
      [...(results ?? [])].sort(
        (a, b) =>
          Number(b.outcome === "counterexample") -
            Number(a.outcome === "counterexample") ||
          Number(a.completion === "complete") -
            Number(b.completion === "complete") ||
          a.propertyId.localeCompare(b.propertyId),
      ),
    [results],
  );
  const rows = useMemo(() => {
    if (filter === "all" && !needle) return ordered;
    return ordered.filter(
      (r) =>
        (filter === "all" ||
          (filter === "unresolved" && r.completion !== "complete") ||
          (filter === "problems" && r.outcome === "counterexample") ||
          (filter === "finished" && r.completion === "complete")) &&
        (!needle ||
          `${r.propertyId} ${r.analysisKind} ${r.outstandingObligations.join(" ")} ${r.assumptions.join(" ")}`
            .toLowerCase()
            .includes(needle)),
    );
  }, [ordered, needle, filter]);
  const locate = useSnapshotLocation(projectRoot, report);
  function sourceLink(span: Span, action: string) {
    const location = locate(span);
    return location.available ? (
      <button className="text-link" onClick={() => onJump(span)}>
        {location.label} · {action} ↗
      </button>
    ) : (
      <p>{location.label} · source unavailable</p>
    );
  }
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
      <div className="filter-bar">
        <input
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
          <option value="finished">Finished checks</option>
        </select>
      </div>
      <p className="muted">{rows.length} matching checks</p>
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
                {targets.get(r.propertyId) === r && (
                  <TraceLink result={r} onTrace={onTrace} />
                )}
              </div>
              {span && sourceLink(span, "Open related source")}
              <ReplayInputs
                result={r}
                trial={trialRunId ? { runId: trialRunId, owners } : undefined}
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
              <details
                key={assumption >= 0 ? needle : ""}
                open={assumption >= 0}
              >
                <summary>Scope, assumptions and provenance</summary>
                <p>
                  Snapshot <code>{r.scope.snapshotHash.slice(0, 12)}</code>
                </p>
                <pre>{JSON.stringify(r.scope.bounds ?? {}, null, 2)}</pre>
                {r.scope.seed && <p>Seed: {r.scope.seed}</p>}
                {r.assumptions.length > 0 && (
                  <EvidenceItems
                    key={needle}
                    kind="Assumptions"
                    rows={r.assumptions}
                    propertyId={r.propertyId}
                    projectRoot={projectRoot}
                    initialRow={assumption}
                  />
                )}
                <p>
                  {Object.entries(r.toolVersions)
                    .map(([k, v]) => `${k} ${v}`)
                    .join(" · ")}
                </p>
              </details>
            </article>
          );
        }}
      </AnalysisList>
      {!rows.length && (
        <div className="empty-state">
          <h3>No matching checks</h3>
          <p>Change the search or status filter to inspect other evidence.</p>
        </div>
      )}
    </>
  );
}
