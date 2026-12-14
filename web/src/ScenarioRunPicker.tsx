// SPDX-License-Identifier: MIT
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import { runPosition } from "./app-helpers";
import { machineCheckLabels } from "./run-context";
import { canCopyScenario } from "./useScenarioSettings";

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
  const matching = runs.filter((run) => canCopyScenario(run, file, entry));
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
            {[
              runPosition(runs, run),
              run.request.kind,
              ...machineCheckLabels(run),
              `seed ${run.request.seed}`,
            ].join(" · ")}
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
