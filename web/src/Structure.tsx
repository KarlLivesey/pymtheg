// SPDX-License-Identifier: MIT
// The Structure analysis view: declarations, their dependency map and the
// consumers a change to the selected declaration could affect.
import { useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { SymbolView } from "../../src/studio/protocol";
import { short } from "./app-helpers";
import { AnalysisList } from "./AnalysisList";
import { DependencyMap, type DependencyGraph } from "./DependencyMap";
import { Button } from "./ui/Button";
import { Empty } from "./ui/Empty";
import { ResultLimit } from "./ResultLimits";

export function Structure({
  symbols,
  report,
  onJump,
  whyEmpty,
  onCheck,
}: {
  symbols: SymbolView[];
  report: Report | null;
  onJump: (span: Span) => void;
  /** Said in the place of all of it, where nothing is declared. */
  whyEmpty: string;
  onCheck: () => void;
}) {
  const [query, setQuery] = useState(""),
    [focus, setFocus] = useState(""),
    [dependentQuery, setDependentQuery] = useState<string | null>(null);
  function select(id: string) {
    setFocus(id);
    setDependentQuery(null);
  }
  const graph = useMemo<DependencyGraph>(() => {
    const incoming = new Map<string, Set<string>>(),
      outgoing = new Map<string, Set<string>>();
    for (const edge of report?.dependencies ?? []) {
      const a = incoming.get(edge.to) ?? new Set<string>();
      a.add(edge.from);
      incoming.set(edge.to, a);
      const b = outgoing.get(edge.from) ?? new Set<string>();
      b.add(edge.to);
      outgoing.set(edge.from, b);
    }
    return {
      incoming,
      outgoing,
      nodes: new Map(symbols.map((s) => [s.id, s])),
    };
  }, [report, symbols]);
  const selected = graph.nodes.get(focus);
  const affected = useMemo(() => {
    const seen = new Set<string>(),
      queue = selected ? [selected.id] : [];
    for (let i = 0; i < queue.length; i++)
      for (const from of graph.incoming.get(queue[i]!) ?? [])
        if (!seen.has(from) && from !== focus) {
          seen.add(from);
          queue.push(from);
        }
    return seen;
  }, [focus, selected, graph]);
  const dependentsOnly = dependentQuery !== null && affected.size > 0;
  const search = dependentsOnly ? dependentQuery : query;
  const scope = dependentsOnly ? affected : null;
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return symbols.filter(
      (s) =>
        (!scope || scope.has(s.id)) &&
        `${s.name} ${s.kind}`.toLowerCase().includes(needle),
    );
  }, [symbols, search, scope]);
  const resource = selected?.kind === "resource" ? selected : undefined;
  if (!symbols.length)
    return (
      <Empty title={whyEmpty}>
        <Button onClick={onCheck}>Check it again</Button>
      </Empty>
    );
  return (
    <>
      <div className="view-intro">
        <ResultLimit of="arrows" />
        <input
          className="search"
          aria-label={
            dependentsOnly ? "Search dependent components" : "Search components"
          }
          placeholder={
            dependentsOnly
              ? "Search dependent components…"
              : "Search components, rules or resources…"
          }
          value={search}
          onChange={(e) =>
            (dependentsOnly ? setDependentQuery : setQuery)(e.target.value)
          }
        />
      </div>
      <DependencyMap
        symbols={symbols}
        graph={graph}
        selected={focus}
        onSelect={select}
        onOpen={(symbol) => onJump(symbol.span)}
      />
      {selected && (
        <div className="impact-summary">
          <b>{short(focus)}</b>
          <span>{affected.size} dependent components</span>
          {affected.size > 0 && (
            <button
              className="text-link"
              onClick={() => setDependentQuery(dependentsOnly ? null : "")}
            >
              {dependentsOnly ? "Show all components" : "Show dependents"}
            </button>
          )}
          <button className="text-link" onClick={() => select("")}>
            Clear selection
          </button>
        </div>
      )}
      {resource && (
        <article className="lifecycle-card">
          <h3>{resource.name} lifecycle</h3>
          <div className="state-list">
            {resource.states?.map((state) => (
              <span
                key={state}
                className={`resource-state ${resource.terminal?.includes(state) ? "terminal" : ""}`}
              >
                {resource.initial === state ? "→ " : ""}
                {state}
                {resource.terminal?.includes(state) ? " ✓" : ""}
              </span>
            ))}
          </div>
          <ul>
            {resource.transitions?.map((t, i) => (
              <li key={i}>
                {t.from} → {t.to}
              </li>
            ))}
          </ul>
          <p className="muted">
            Declared transitions; reachability alone does not prove eventual
            cleanup.
          </p>
        </article>
      )}
      <AnalysisList label="Component pages" rows={filtered}>
        {(s) => (
          <article
            key={s.id}
            className={`symbol-card ${affected.has(s.id) ? "affected" : ""} ${focus === s.id ? "focused" : ""}`}
          >
            <button className="symbol-main" onClick={() => select(s.id)}>
              <span className="symbol-kind">{s.kind}</span>
              <span>
                <strong>{s.name}</strong>
                <small>{s.signature}</small>
              </span>
              {affected.has(s.id) && (
                <span className="badge pending">affected</span>
              )}
            </button>
            <button
              className="source-link"
              aria-label={`Go to definition of ${s.name}`}
              onClick={() => onJump(s.span)}
            >
              Source
            </button>
          </article>
        )}
      </AnalysisList>
      {!filtered.length && (
        <Empty title="No components in this view">
          <p>Try a different component name or kind.</p>
        </Empty>
      )}
    </>
  );
}
