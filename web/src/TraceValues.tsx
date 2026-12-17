// SPDX-License-Identifier: MIT
import { useMemo, useRef, useState } from "react";
import { traceValues } from "../../src/reporting/trace";
import { useAnalysisPage } from "./AnalysisList";
import { object } from "./app-helpers";
import { narrowingSearch } from "./narrowing-search";
import { TraceChanges } from "./TraceChanges";
import type { TraceSettings } from "./useAnalysisSelection";
import { displayValue } from "./display";

const pageSize = 25;

// Narrow both sides before comparing so following one name never scans the
// entire state. Keep a missing key absent to preserve Added and Removed.
function selectedValues(values: Record<string, unknown>, name: string | null) {
  if (name === null) return values;
  return Object.hasOwn(values, name) ? { [name]: values[name] } : {};
}

export function TraceValues({
  settings,
  byStep,
  states,
  index,
  canFollow,
  onStep,
}: {
  settings: TraceSettings;
  byStep: readonly (Record<string, unknown> | undefined)[];
  states: Record<string, unknown>[];
  index: number;
  canFollow: boolean;
  onStep: (step: number) => void;
}) {
  const { pinnedStep, setPinnedStep } = settings;
  const previous = states[pinnedStep ?? index - 1]?.values;
  const current = states[index]?.values;
  const { follow, setFollow, query, setQuery, onlyChanges, setOnlyChanges } =
    settings;
  const prior = object(previous) ? previous : null;
  const canSwap =
    pinnedStep !== null && pinnedStep !== index && prior && object(current);
  // Only a new follow action moves focus, never a return to this tab.
  const [focusNext, setFocusNext] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const all = useMemo(() => {
    if (!object(current)) return [];
    const values = selectedValues(current, follow);
    // Without a comparison step there are no changes to compute or show.
    if (!prior)
      return Object.keys(values).map((name) => ({
        name,
        before: undefined,
        after: values[name],
        changed: false,
      }));
    return Array.from(traceValues(selectedValues(prior, follow), values));
  }, [prior, current, follow]);
  const needle = follow === null ? query.trim().toLowerCase() : "";
  const search = useMemo(
    () =>
      narrowingSearch(all, (candidates, term) => {
        const rows = term
          ? candidates.filter((row) => row.name.toLowerCase().includes(term))
          : candidates;
        const changes = prior ? rows.filter((row) => row.changed) : [];
        return {
          rows,
          changes,
          firstChange: changes[0] ? rows.indexOf(changes[0]) : 0,
        };
      }),
    [all, prior],
  );
  const { rows: matches, changes, firstChange } = search(needle);
  const filtered = follow === null && prior !== null && onlyChanges;
  const { page, pager } = useAnalysisPage({
    label: "Trace state values",
    rows: filtered ? changes : matches,
    initialRow: filtered ? 0 : firstChange,
    pageSize,
    onMove: () => list.current?.scrollIntoView({ block: "start" }),
  });

  if (follow === null && pinnedStep === null && !object(current))
    return <p>State values unavailable.</p>;
  return (
    <div ref={list} tabIndex={-1} role="group" aria-label="Trace state values">
      {states.length > 1 && (pinnedStep !== null || object(current)) && (
        <div className="trace-jump">
          <button
            className="button secondary"
            onClick={() => setPinnedStep(pinnedStep === null ? index : null)}
          >
            {pinnedStep === null
              ? `Pin step ${index}`
              : `Unpin step ${pinnedStep}`}
          </button>
          {canSwap && (
            <button
              className="button secondary"
              onClick={() => {
                setPinnedStep(index);
                onStep(pinnedStep);
              }}
            >
              Swap steps
            </button>
          )}
        </div>
      )}
      {follow !== null && canFollow ? (
        <TraceChanges
          settings={settings}
          byStep={byStep}
          states={states}
          index={index}
          name={follow}
          focusNext={focusNext}
          onStep={onStep}
          onClose={() => {
            setFollow(null);
            list.current?.focus();
          }}
        />
      ) : (
        <>
          {(all.length > pageSize || query.length > 0) && (
            <input
              className="search"
              type="search"
              aria-label="Filter state names"
              placeholder="Filter state names…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {prior && (
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={onlyChanges}
                onChange={(event) => setOnlyChanges(event.target.checked)}
              />
              Show changes only ({changes.length})
            </label>
          )}
          {pager}
        </>
      )}
      {!object(current) ? (
        <p>State values unavailable.</p>
      ) : follow !== null && !matches.length ? (
        <p role="status">Not in scope at this step.</p>
      ) : needle && !matches.length ? (
        <p role="status">No matching state names at this step.</p>
      ) : filtered && !page.length ? (
        <p role="status">
          No {needle && "matching "}state values{" "}
          {pinnedStep === null
            ? "changed at this step."
            : `differ from step ${pinnedStep}.`}
        </p>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>State</th>
              <th>{pinnedStep === null ? "Previous" : `Step ${pinnedStep}`}</th>
              <th>{pinnedStep === null ? "Current" : `Step ${index}`}</th>
            </tr>
          </thead>
          <tbody>
            {page.map(({ name, before, after, changed }) => {
              const label =
                !prior || !changed
                  ? null
                  : before === undefined
                    ? "Added"
                    : after === undefined
                      ? "Removed"
                      : "Changed";
              return (
                <tr key={name} className={label ? "changed" : ""}>
                  <th scope="row">
                    {canFollow && follow === null ? (
                      <button
                        className="text-link"
                        aria-label={`${name} — follow changes`}
                        title="Follow changes"
                        onClick={() => {
                          setFocusNext(true);
                          setFollow(name);
                        }}
                      >
                        {name}
                      </button>
                    ) : (
                      name
                    )}
                    {label && <small>{label}</small>}
                  </th>
                  <td>{before === undefined ? "—" : displayValue(before)}</td>
                  <td>{after === undefined ? "—" : displayValue(after)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
