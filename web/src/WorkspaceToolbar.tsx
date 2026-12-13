// SPDX-License-Identifier: MIT
// The toolbar above the open design: file name and save state, the behaviour
// entry point and the check, simulate, verify and cancel controls.
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import { basename } from "./app-helpers";

export function WorkspaceToolbar({
  file,
  modalOpen,
  lastSave,
  dirty,
  frozen,
  entry,
  entries,
  selectedEntry,
  onEntry,
  tryOpen,
  onTryToggle,
  onScenario,
  onSave,
  onRun,
  connected,
  active,
  onCancel,
}: {
  file: string;
  modalOpen: boolean;
  lastSave: { path: string; newer: boolean } | null;
  dirty: boolean;
  frozen: boolean;
  entry: string;
  entries: SymbolView[];
  selectedEntry: SymbolView | undefined;
  onEntry: (name: string) => void;
  tryOpen: boolean;
  onTryToggle: () => void;
  onScenario: () => void;
  onSave: () => void;
  onRun: (kind?: "check" | "simulate" | "verify") => void;
  connected: boolean;
  active: StudioRun | undefined;
  onCancel: (run: StudioRun) => void;
}) {
  return (
    <div className="workspace-toolbar">
      <div className="current-file">
        <span className="file-icon">p</span>
        {/* Named for a screen reader in full; no hidden text, which reads
            as a clipped name. */}
        <h2
          className="current-file-name"
          title={file}
          aria-label={`Design editor: ${basename(file) || "Open a specification"}`}
        >
          {basename(file) || "Open a specification"}
        </h2>
        <span
          className="file-save-state muted"
          role={!modalOpen && lastSave?.path === file ? "status" : undefined}
        >
          <span aria-hidden="true">
            {dirty ? "Unsaved" : lastSave?.path === file ? "Saved" : ""}
          </span>
          <span className="sr-only">
            {dirty
              ? lastSave?.path === file && lastSave.newer
                ? `Saved ${basename(file)}; newer edits remain in your buffer.`
                : `Unsaved changes in ${basename(file)}`
              : lastSave?.path === file
                ? `Saved ${basename(file)}`
                : ""}
          </span>
        </span>
        {frozen && <span className="badge snapshot">RUN SNAPSHOT</span>}
        <button
          className="button secondary"
          onClick={() => onSave()}
          disabled={!dirty || frozen}
        >
          Save
        </button>
      </div>
      <div className="run-controls">
        <button
          className="button primary"
          onClick={() => onRun()}
          disabled={!file || !connected}
        >
          Check design
        </button>
        <div className="behaviour-controls" role="group" aria-label="Behaviour">
          <select
            aria-label="Behaviour entry point"
            value={entry}
            onChange={(e) => onEntry(e.target.value)}
          >
            <option value="">Select entry</option>
            {entry && !selectedEntry && (
              <option value={entry} disabled>
                {entry} · unavailable
              </option>
            )}
            {entries.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name} · {s.kind}
              </option>
            ))}
          </select>
          {selectedEntry?.kind === "flow" && (
            <button
              className="button secondary"
              aria-pressed={tryOpen}
              onClick={onTryToggle}
            >
              Try inputs
            </button>
          )}
          <button className="button secondary" onClick={onScenario}>
            Scenario
          </button>
          <button
            className="button secondary"
            onClick={() => onRun("simulate")}
            disabled={!file || !selectedEntry || !connected}
          >
            Simulate
          </button>
          <button
            className="button secondary"
            onClick={() => onRun("verify")}
            disabled={!file || !selectedEntry || !connected}
            title="Exhaustive finite-state checking"
          >
            Verify
          </button>
        </div>
        {active && (
          <button className="button stop" onClick={() => onCancel(active)}>
            ■ Cancel
          </button>
        )}
      </div>
    </div>
  );
}
