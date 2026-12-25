// SPDX-License-Identifier: MIT
// The toolbar above the open design: file name and save state, the behaviour
// entry point and the check, simulate, verify and cancel controls.
import { useMemo, useRef, useState } from "react";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import type { Scenario } from "../../src/shared/config";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import { basename, object } from "./app-helpers";
import { api } from "./api";
import { Slot } from "./Slots";
import { Button } from "./ui/Button";

// Count only explicitly supplied whole input domains. Nested examples
// and source-derived domains need the engine to determine their size.
function scopeLabel(name: string, scope: Scenario["scope"], entry: SymbolView) {
  const inputs = scope.inputs;
  const parameters = entry.callable?.parameters;
  if (
    entry.kind === "flow" &&
    parameters?.length &&
    object(inputs) &&
    Object.keys(inputs).length === parameters.length
  ) {
    let count = 1;
    for (const p of parameters) {
      if (!Object.hasOwn(inputs, p.name)) return name;
      const examples = inputs[p.name];
      if (!Array.isArray(examples) || !examples.length) return name;
      count *= examples.length;
      if (!Number.isSafeInteger(count)) return name;
    }
    return (
      name +
      " · " +
      count +
      (count === 1 ? " input combination" : " input combinations")
    );
  }
  return name;
}

export function useRunScopes(
  file: string,
  selectedEntry: SymbolView | undefined,
  scenarios: Record<string, Scenario> | undefined,
  scopeApplied: boolean,
) {
  const saved = useMemo(
    () =>
      selectedEntry
        ? Object.entries(scenarios ?? {})
            .filter(
              ([, s]) => s.file === file && s.entry === selectedEntry.name,
            )
            .map(([name, s]) => ({
              name,
              label: scopeLabel(name, s.scope, selectedEntry),
            }))
        : [],
    [scenarios, file, selectedEntry],
  );
  const needsScope = saved.length > 0 && !scopeApplied;
  return { saved, needsScope };
}

// The editor and other workspace views share one cancellation request.
// A successful reply acknowledges the request. Run events tell us when it stops.
export function useRunCancellation(active: StudioRun | undefined) {
  const [request, setRequest] = useState<{ id: string; error: string }>();
  if (!active) return;
  const id = active.id;
  const current = request?.id === id ? request : undefined;
  const pending = !!current && !current.error;
  return {
    pending,
    error: current?.error,
    cancel: () => {
      // Keep both buttons focusable for retry while blocking repeat requests.
      if (pending) return;
      const attempt = { id, error: "" };
      setRequest(attempt);
      void api("cancel", { id }).catch((error) => {
        setRequest((latest) =>
          latest === attempt ? { id, error: String(error) } : latest,
        );
      });
    },
  };
}

export function WorkspaceToolbar({
  file,
  modalOpen,
  saving,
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
  scopes: { saved, needsScope },
  scopeName,
  onScope,
  onSave,
  onRun,
  onCheckDeadlocks,
  connected,
  otherRun,
  cancellation,
}: {
  file: string;
  modalOpen: boolean;
  saving: boolean;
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
  scopes: ReturnType<typeof useRunScopes>;
  scopeName: string | undefined;
  onScope: (name: string | undefined) => void;
  onSave: () => void;
  onRun: (kind?: "check" | "simulate" | "verify") => void;
  onCheckDeadlocks: () => void;
  connected: boolean;
  otherRun: StudioRun | undefined;
  cancellation: ReturnType<typeof useRunCancellation>;
}) {
  const controls = useRef<HTMLDivElement>(null);
  const cancelButton = useFocusOnRemoval(controls);
  // Reuse the whole select so cursor moves do not make React scan every
  // option to restore the same controlled value.
  const entryPicker = useMemo(
    () => (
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
    ),
    [entry, entries, selectedEntry, onEntry],
  );
  const savedHere = lastSave?.path === file;
  function saveAnnouncement() {
    const name = basename(file);
    if (saving) return `Saving ${name}…`;
    if (!dirty) return savedHere ? `Saved ${name}` : "";
    if (savedHere && lastSave.newer)
      return `Saved ${name}; newer edits remain in your buffer.`;
    return `Unsaved changes in ${name}`;
  }
  const canRun = file && selectedEntry && connected && !needsScope;
  return (
    <>
      <Slot name="where">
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
          role={!modalOpen && (saving || savedHere) ? "status" : undefined}
        >
          <span aria-hidden="true">
            {saving ? "Saving…" : dirty ? "Unsaved" : savedHere ? "Saved" : ""}
          </span>
          <span className="sr-only">{saveAnnouncement()}</span>
        </span>
        {frozen && <span className="badge snapshot">Text of the check</span>}
      </Slot>
      <Slot name="views">
        <Button
          bar
          title="Save (Ctrl / ⌘ S)"
          onClick={() => onSave()}
          reason={
            frozen
              ? "This is the text of an earlier check."
              : dirty
                ? undefined
                : "Nothing has changed since the last save."
          }
        >
          Save
        </Button>
      </Slot>
      <Slot name="actions">
        <div
          ref={controls}
          className="run-controls"
          role="group"
          aria-label="Design run controls"
          tabIndex={-1}
        >
          <button
            className="button primary"
            onClick={() => onRun()}
            disabled={!file || !connected}
          >
            Check design
          </button>
          <div
            className="behaviour-controls"
            role="group"
            aria-label="Behaviour"
          >
            {entryPicker}
            {/* Always there: what a check finds out must not move the rest. */}
            <Button
              aria-pressed={tryOpen}
              onClick={onTryToggle}
              reason={
                selectedEntry?.kind === "flow"
                  ? undefined
                  : "Choose a flow to try inputs on."
              }
            >
              Try inputs
            </Button>
            {saved.length > 0 && (
              <select
                aria-label="Run scope"
                value={
                  needsScope
                    ? ""
                    : scopeName === undefined
                      ? "custom"
                      : "saved:" + scopeName
                }
                onChange={(event) => {
                  const value = event.target.value;
                  onScope(value === "custom" ? undefined : value.slice(6));
                }}
              >
                {needsScope && (
                  <option value="" disabled>
                    Choose scope · {saved.length} saved
                  </option>
                )}
                {saved.map(({ name, label }) => (
                  <option key={name} value={"saved:" + name}>
                    {label}
                  </option>
                ))}
                <option value="custom">Custom scope</option>
              </select>
            )}
            <button className="button secondary" onClick={onScenario}>
              Scenario
            </button>
            <button
              className="button secondary"
              onClick={() => onRun("simulate")}
              disabled={!canRun}
            >
              Simulate
            </button>
            <button
              className="button secondary"
              onClick={() => onRun("verify")}
              disabled={!canRun}
              title="Exhaustive finite-state checking"
            >
              Verify
            </button>
            {selectedEntry?.kind === "machine" && (
              <button
                className="button secondary"
                onClick={onCheckDeadlocks}
                disabled={!canRun}
                title="Verify that every reachable state enables an event"
              >
                Check for deadlocks
              </button>
            )}
          </div>
        </div>
      </Slot>
      <Slot name="run">
        {cancellation && (
          <button
            ref={cancelButton}
            className="button stop"
            aria-label={
              otherRun
                ? `${cancellation.pending ? "Cancelling" : "Cancel"} run for ${otherRun.request.file}`
                : undefined
            }
            onClick={cancellation.cancel}
            aria-disabled={cancellation.pending}
          >
            {cancellation.pending ? "Cancelling…" : "■ Cancel"}
          </button>
        )}
      </Slot>
    </>
  );
}
