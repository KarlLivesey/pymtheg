// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";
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
    return (name: string) =>
      exact ? name === term : name.toLowerCase().includes(term);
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
  };
  byStep: readonly Step[];
  index: number | null;
  pathLabel?: string;
  start?: number;
  onStep: (step: number) => void;
}) {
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
  if (!searchable) return null;

  function find(direction: 1 | -1) {
    if (!matches) return;
    // With no selection, start at the page boundary. Otherwise wrap once.
    const from = index ?? (direction === 1 ? start - 1 : start);
    for (let distance = 1; distance <= byStep.length; distance++) {
      const step =
        (from + direction * distance + byStep.length) % byStep.length;
      const name = operation(byStep[step]);
      if (typeof name !== "string") continue;
      if (matches(name)) {
        setMessage(
          step === index
            ? `Only match at step ${pathLabel ? step + 1 : step}`
            : "",
        );
        onStep(step);
        return;
      }
    }
    setMessage("No matching events");
  }

  return (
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
              !event.nativeEvent.isComposing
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
      <output>
        {message || (pathLabel && index !== null ? `Step ${index + 1}` : "")}
      </output>
    </form>
  );
}
