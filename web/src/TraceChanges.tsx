// SPDX-License-Identifier: MIT
import { useState } from "react";
import { traceValueChanged } from "../../src/reporting/trace";
import { object } from "./app-helpers";

export function TraceChanges({
  states,
  index,
  name,
  onStep,
  onClose,
}: {
  states: Record<string, unknown>[];
  index: number;
  name: string;
  onStep: (step: number) => void;
  onClose: () => void;
}) {
  const [message, setMessage] = useState("");
  function jump(direction: 1 | -1) {
    // Step zero is the initial state. Compare each transition to its own
    // predecessor, even when searching backwards or wrapping around.
    for (let distance = 1; distance <= states.length; distance++) {
      const step =
        (index + direction * distance + states.length) % states.length;
      if (!step) continue;
      const previous = states[step - 1]?.values;
      const current = states[step]?.values;
      if (!object(previous) || !object(current)) continue;
      const before = Object.hasOwn(previous, name) ? previous[name] : undefined;
      const after = Object.hasOwn(current, name) ? current[name] : undefined;
      if (traceValueChanged(before, after)) {
        setMessage(step === index ? `Only change at step ${step}` : "");
        onStep(step);
        return;
      }
    }
    setMessage("No recorded changes");
  }
  return (
    <div className="trace-jump">
      <strong>Following {name}</strong>
      <button className="button secondary" onClick={() => jump(-1)}>
        Previous change
      </button>
      <button className="button secondary" autoFocus onClick={() => jump(1)}>
        Next change
      </button>
      <button className="text-link" onClick={onClose}>
        Stop following
      </button>
      <output>{message}</output>
    </div>
  );
}
