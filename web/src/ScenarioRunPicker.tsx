// SPDX-License-Identifier: MIT
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import { runPosition } from "./app-helpers";

export function ScenarioRunPicker({
  runs,
  file,
  entry,
  value,
  onCopy,
}: {
  runs: StudioRun[];
  file: string;
  entry: SymbolView;
  value: string;
  onCopy: (run: StudioRun) => void;
}) {
  // Imported reports have a synthetic request without the original settings.
  const matching = runs.filter(
    ({ status, request }) =>
      status === "completed" &&
      request.clientId !== "imported" &&
      (request.kind === "simulate" || request.kind === "verify") &&
      request.file === file &&
      request.entry === entry.id,
  );
  if (!matching.length) return null;
  return (
    <label>
      Copy settings from a run
      <select
        aria-label="Copy settings from a run"
        value={value}
        onChange={(event) => {
          const run = matching.find((r) => r.id === event.target.value);
          if (run) onCopy(run);
        }}
      >
        <option value="" disabled>
          Choose a run for {entry.name}…
        </option>
        {matching.map((run) => (
          <option key={run.id} value={run.id}>
            {runPosition(runs, run)} · {run.request.kind} · seed{" "}
            {run.request.seed}
          </option>
        ))}
      </select>
      <span className="muted">
        Copy the scope, seed and limits into this draft. Your source stays
        unchanged.
      </span>
    </label>
  );
}
