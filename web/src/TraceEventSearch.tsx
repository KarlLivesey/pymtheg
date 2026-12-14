// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";

export function TraceEventSearch({
  query,
  onQuery,
  byStep,
  index,
  onStep,
}: {
  query: string;
  onQuery: (query: string) => void;
  byStep: (Record<string, unknown> | undefined)[];
  index: number;
  onStep: (step: number) => void;
}) {
  const [message, setMessage] = useState("");
  const searchable = useMemo(
    () =>
      byStep.some(
        (event) =>
          typeof event?.operation === "string" && event.operation.trim(),
      ),
    [byStep],
  );
  if (!searchable) return null;

  const term = query.trim().toLowerCase();
  function find(direction: 1 | -1) {
    if (!term) return;
    // Search once per jump, including the current step only after wrapping.
    for (let distance = 1; distance <= byStep.length; distance++) {
      const step =
        (index + direction * distance + byStep.length) % byStep.length;
      const name = byStep[step]?.operation;
      if (typeof name === "string" && name.toLowerCase().includes(term)) {
        setMessage(step === index ? `Only match at step ${step}` : "");
        onStep(step);
        return;
      }
    }
    setMessage("No matching events");
  }

  return (
    <form
      className="trace-jump"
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
          value={query}
          onChange={(event) => {
            onQuery(event.target.value);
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
      <button
        className="button secondary"
        type="button"
        disabled={!term}
        onClick={() => find(-1)}
      >
        Previous match
      </button>
      <button className="button secondary" type="submit" disabled={!term}>
        Next match
      </button>
      <output>{message}</output>
    </form>
  );
}
