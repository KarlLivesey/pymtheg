// SPDX-License-Identifier: MIT
import { isComposing } from "./search-keys";
import { useMemo, useRef, useState } from "react";
import { useChanged } from "./useChanged";

type Step = string | Record<string, unknown> | undefined;

function operation(step: Step) {
  return typeof step === "string" ? step : step?.operation;
}

export function eventTerm({ query, exact }: EventFilter) {
  return exact ? query : query.trim().toLowerCase();
}

export function useEventMatch(query: string, exact: boolean) {
  const term = eventTerm({ query, exact });
  return useMemo(() => {
    if (!term) return;
    if (exact) return (name: string) => name === term;
    // Traces often cycle through a few operations. Drop the cache when
    // many distinct names or bindings make reuse less likely.
    let results: Map<string, boolean> | undefined = new Map();
    return (name: string) => {
      const known = results?.get(name);
      if (known !== undefined) return known;
      const matched = name.toLowerCase().includes(term);
      if (results) {
        if (results.size < 32) results.set(name, matched);
        else results = undefined;
      }
      return matched;
    };
  }, [term, exact]);
}

export type EventFilter = { query: string; exact: boolean };

export function EventNameFilter({
  label,
  filter,
  onChange,
}: {
  label: string;
  filter: EventFilter;
  onChange: (filter: EventFilter) => void;
}) {
  return (
    <>
      <input
        className="search"
        type="search"
        aria-label={label}
        placeholder="Search events…"
        value={filter.query}
        onChange={(e) => onChange({ ...filter, query: e.target.value })}
      />
      <label className="compare-toggle">
        <input
          type="checkbox"
          aria-label={`Exact name · ${label}`}
          checked={filter.exact}
          onChange={(e) => onChange({ ...filter, exact: e.target.checked })}
        />
        Exact name
      </label>
    </>
  );
}

// Remember one gap between adjacent matches, including across the wrap.
// A manual jump or page boundary need not itself be a match.
export function stepNavigator(
  length: number,
  matches: (step: number) => boolean,
) {
  let before: number | undefined;
  let after: number | undefined;
  let empty = false;
  return (from: number, direction: 1 | -1) => {
    if (empty) return;
    if (before !== undefined && after !== undefined) {
      if (direction === 1 && from === before) return after;
      if (direction === -1 && from === after) return before;
    }
    for (let distance = 1; distance <= length; distance++) {
      const step = (from + direction * distance + length) % length;
      if (!matches(step)) continue;
      const origin =
        from === before || from === after || from === step ? from : undefined;
      before = direction === 1 ? origin : step;
      after = direction === 1 ? step : origin;
      return step;
    }
    empty = true;
  };
}

export function EventSearch({
  settings,
  byStep,
  index,
  pathLabel,
  start = 0,
  onStep,
}: {
  settings: {
    eventQuery: string;
    exactEvent: boolean;
    setEventQuery: (query: string) => void;
    setExactEvent: (exact: boolean) => void;
    searchForEvent: (name: string) => void;
  };
  byStep: readonly Step[];
  index: number | null;
  pathLabel?: string;
  start?: number;
  onStep: (step: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  if (useChanged([byStep, start, index])) setMessage("");
  const searchable = useMemo(
    () =>
      byStep.some((step) => {
        const name = operation(step);
        return typeof name === "string" && name.trim();
      }),
    [byStep],
  );
  const { eventQuery, setEventQuery, exactEvent, setExactEvent } = settings;
  const matches = useEventMatch(eventQuery, exactEvent);
  const navigate = useMemo(
    () =>
      matches &&
      stepNavigator(byStep.length, (step) => {
        const name = operation(byStep[step]);
        return typeof name === "string" && matches(name);
      }),
    [byStep, matches],
  );
  if (!searchable) return null;
  const selected = index === null ? undefined : operation(byStep[index]);

  function find(direction: 1 | -1) {
    if (!navigate) return;
    // With no selection, start at the page boundary. Otherwise wrap once.
    const from = index ?? (direction === 1 ? start - 1 : start);
    const step = navigate(from, direction);
    if (step === undefined) {
      setMessage("No matching events");
      return;
    }
    setMessage(
      step === index ? `Only match at step ${pathLabel ? step + 1 : step}` : "",
    );
    onStep(step);
  }

  const search = (
    <form
      className="trace-jump"
      aria-label={pathLabel}
      onSubmit={(event) => {
        event.preventDefault();
        find(1);
      }}
    >
      <label>
        Find event
        <input
          ref={input}
          className="text-input"
          type="search"
          aria-label={pathLabel && `Find event · ${pathLabel}`}
          value={eventQuery}
          onChange={(event) => {
            setEventQuery(event.target.value);
            setMessage("");
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              event.shiftKey &&
              !isComposing(event)
            ) {
              event.preventDefault();
              find(-1);
            }
          }}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={exactEvent}
          onChange={(event) => {
            setExactEvent(event.target.checked);
            setMessage("");
          }}
        />
        Exact name
      </label>
      <button
        className="button secondary"
        type="button"
        disabled={!matches}
        onClick={() => find(-1)}
      >
        Previous match
      </button>
      <button className="button secondary" type="submit" disabled={!matches}>
        Next match
      </button>
      {typeof selected === "string" && selected.trim() && (
        <button
          className="button secondary"
          type="button"
          onClick={() => {
            settings.searchForEvent(selected);
            setMessage("");
            input.current?.focus();
          }}
        >
          Find this event
        </button>
      )}
      <output>
        {message || (pathLabel && index !== null ? `Step ${index + 1}` : "")}
      </output>
    </form>
  );
  if (!pathLabel) return search;
  return (
    <>
      <StepJump
        steps={byStep}
        pathLabel={pathLabel}
        onStep={(step) => {
          setMessage("");
          onStep(step);
        }}
      />
      {search}
    </>
  );
}

// Paths number their first event 1. Trace includes the initial state at 0,
// even when an imported trace has no aligned events to search.
export function StepJump({
  steps,
  pathLabel,
  onStep,
}: {
  steps: readonly unknown[];
  pathLabel?: string;
  onStep: (index: number) => void;
}) {
  const first = pathLabel ? 1 : 0;
  const last = first + steps.length - 1;
  const [value, setValue] = useState("");
  if (useChanged([steps])) setValue("");
  return (
    <form
      className="trace-jump"
      onSubmit={(event) => {
        event.preventDefault();
        const step = Number(value);
        if (value && Number.isInteger(step) && step >= first && step <= last) {
          onStep(step - first);
          setValue("");
        }
      }}
    >
      <label>
        {pathLabel ? "Path step" : "Trace step"}
        <input
          className="text-input"
          aria-label={pathLabel && `Path step · ${pathLabel}`}
          name="step"
          type="number"
          min={first}
          max={last}
          required
          placeholder={`${first}–${last}`}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <button
        className="button secondary"
        type="submit"
        aria-label={pathLabel && `Go to step · ${pathLabel}`}
      >
        Go to step
      </button>
    </form>
  );
}
