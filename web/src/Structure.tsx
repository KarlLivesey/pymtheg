// SPDX-License-Identifier: MIT
// The Structure analysis view: declarations, their dependency map and the
// consumers a change to the selected declaration could affect.
import { useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { SymbolView } from "../../src/studio/protocol";
import { short } from "./app-helpers";
import { DependencyMap } from "./DependencyMap";

export function Structure({
  symbols,
  report,
  onJump,
}: {
  symbols: SymbolView[];
  report: Report | null;
  onJump: (span: Span) => void;
}) {
  const [query, setQuery] = useState(""),
    [focus, setFocus] = useState("");
  const edges = useMemo(() => report?.dependencies ?? [], [report]);
  const filtered = symbols.filter((s) =>
    `${s.name} ${s.kind}`.toLowerCase().includes(query.toLowerCase()),
  );
  const affected = useMemo(() => {
    const seen = new Set<string>(),
      queue = focus ? [focus] : [];
    const reverse = new Map<string, string[]>();
    for (const e of edges) {
      const list = reverse.get(e.to) ?? [];
      list.push(e.from);
      reverse.set(e.to, list);
    }
    for (let i = 0; i < queue.length; i++)
      for (const from of reverse.get(queue[i]!) ?? [])
        if (!seen.has(from) && from !== focus) {
          seen.add(from);
          queue.push(from);
        }
    return seen;
  }, [focus, edges]);
  const resource = symbols.find((s) => s.id === focus && s.kind === "resource");
  return (
    <>
      <div className="view-intro">
        <h2>See the shape of the design</h2>
        <p>
          Explore declarations and the consumers that could be affected by a
          change.
        </p>
        <input
          className="search"
          aria-label="Search components"
          placeholder="Search components, rules or resources…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <DependencyMap
        symbols={symbols}
        edges={edges}
        selected={focus}
        onSelect={setFocus}
        onOpen={(symbol) => onJump(symbol.span)}
      />
      {focus && (
        <div className="impact-summary">
          <b>{short(focus)}</b>
          <span>{affected.size} dependent components</span>
          <button className="text-link" onClick={() => setFocus("")}>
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
      {filtered.slice(0, 200).map((s) => (
        <article
          key={s.id}
          className={`symbol-card ${affected.has(s.id) ? "affected" : ""} ${focus === s.id ? "focused" : ""}`}
        >
          <button className="symbol-main" onClick={() => setFocus(s.id)}>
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
            ↗
          </button>
        </article>
      ))}
      {!filtered.length && (
        <div className="empty-state">
          <h2>No components in this view</h2>
          <p>Run a local check to load the typed structure of this file.</p>
        </div>
      )}
    </>
  );
}
