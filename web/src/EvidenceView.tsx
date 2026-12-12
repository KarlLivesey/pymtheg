// SPDX-License-Identifier: MIT
import { useMemo, useRef, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { SymbolView } from "../../src/studio/protocol";
import type { Span } from "../../src/shared/identity";
import { outcomeLabel, propertyLabel } from "../../src/reporting/status";
import { displayProjectPaths } from "../../src/shared/display-paths";
import { AnalysisList, useAnalysisPage } from "./AnalysisList";
import { propertyOwnerId } from "./app-helpers";

function EvidenceItems({
  rows,
  kind,
  propertyId,
  projectRoot,
  query,
}: {
  rows: string[];
  kind: "Assumptions" | "Obligations";
  propertyId: string;
  projectRoot: string;
  query: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const pageSize = kind === "Assumptions" ? 30 : 20;
  const initialRow = useMemo(
    () =>
      query && rows.length > pageSize
        ? rows.findIndex((item) => item.toLowerCase().includes(query))
        : 0,
    [rows, query, pageSize],
  );
  const { page, pager, start } = useAnalysisPage({
    rows,
    pageSize,
    initialRow,
    label: `${kind} for ${displayProjectPaths(propertyId, projectRoot)}`,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });
  return (
    <div ref={list} className="evidence-items">
      {pager}
      <ul className={kind === "Obligations" ? "obligations" : undefined}>
        {page.map((item, i) => (
          <li key={start + i}>{displayProjectPaths(item, projectRoot)}</li>
        ))}
      </ul>
    </div>
  );
}

export function EvidenceView({
  report,
  symbols,
  onJump,
  projectRoot,
}: {
  report: Report | null;
  symbols: SymbolView[];
  onJump: (span: Span) => void;
  projectRoot: string;
}) {
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all");
  const needle = query.toLowerCase();
  const rows = useMemo(() => {
    const list = (report?.results ?? []).filter(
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
    return [...list].sort(
      (a, b) =>
        Number(b.outcome === "counterexample") -
          Number(a.outcome === "counterexample") ||
        Number(a.completion === "complete") -
          Number(b.completion === "complete") ||
        a.propertyId.localeCompare(b.propertyId),
    );
  }, [report, needle, filter]);
  const owners = useMemo(
    () => new Map(symbols.map((s) => [s.id, s])),
    [symbols],
  );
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
      <AnalysisList label="Evidence pages" rows={rows}>
        {(r) => {
          const owner = owners.get(propertyOwnerId(r.propertyId)),
            span = r.diagnostics[0]?.span ?? owner?.span;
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
              </div>
              {span && (
                <button className="text-link" onClick={() => onJump(span)}>
                  Open related source ↗
                </button>
              )}
              {r.outstandingObligations.length > 0 && (
                <>
                  <h4>Still to resolve</h4>
                  <EvidenceItems
                    key={needle}
                    kind="Obligations"
                    rows={r.outstandingObligations}
                    propertyId={r.propertyId}
                    projectRoot={projectRoot}
                    query={needle}
                  />
                </>
              )}
              <details>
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
                    query={needle}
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
