// SPDX-License-Identifier: MIT
import { useState } from "react";
import { traceChange } from "../../src/reporting/trace";
import { object } from "./app-helpers";
import { useEventMatch } from "./EventSearch";
import type { TraceSettings } from "./useAnalysisSelection";
import { useChanged } from "./useChanged";

export function TraceChanges({
  settings,
  byStep,
  states,
  index,
  name,
  focusNext,
  onStep,
  onClose,
}: {
  settings: TraceSettings;
  byStep: readonly (Record<string, unknown> | undefined)[];
  states: Record<string, unknown>[];
  index: number;
  name: string;
  focusNext: boolean;
  onStep: (step: number) => void;
  onClose: () => void;
}) {
  const [message, setMessage] = useState("");
  const { eventQuery, exactEvent, matchingEventsOnly, setMatchingEventsOnly } =
    settings;
  const matches = useEventMatch(eventQuery, exactEvent);
  const matchEvent = matchingEventsOnly ? matches : undefined;
  if (useChanged([index, matchEvent])) setMessage("");
  function jump(direction: 1 | -1) {
    // Step zero is the initial state. Compare each transition to its own
    // predecessor, even when searching backwards or wrapping around.
    for (let distance = 1; distance <= states.length; distance++) {
      const step =
        (index + direction * distance + states.length) % states.length;
      if (!step) continue;
      if (matchEvent) {
        const operation = byStep[step]?.operation;
        if (typeof operation !== "string" || !matchEvent(operation)) continue;
      }
      const previous = states[step - 1]?.values;
      const current = states[step]?.values;
      if (!object(previous) || !object(current)) continue;
      if (traceChange(previous, current, name)) {
        setMessage(
          step === index
            ? `Only ${matchEvent ? "matching " : ""}change at step ${step}`
            : "",
        );
        onStep(step);
        return;
      }
    }
    setMessage(
      matchEvent ? "No changes at matching events" : "No recorded changes",
    );
  }
  return (
    <div className="trace-jump">
      <strong>Following {name}</strong>
      {matches && (
        <label>
          <input
            type="checkbox"
            checked={matchingEventsOnly}
            onChange={(e) => setMatchingEventsOnly(e.target.checked)}
          />
          Only matching events
        </label>
      )}
      <button className="button secondary" onClick={() => jump(-1)}>
        Previous change
      </button>
      <button
        className="button secondary"
        autoFocus={focusNext}
        onClick={() => jump(1)}
      >
        Next change
      </button>
      <button className="text-link" onClick={onClose}>
        Stop following
      </button>
      <output>{message}</output>
    </div>
  );
}
