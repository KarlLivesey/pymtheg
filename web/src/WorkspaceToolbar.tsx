// SPDX-License-Identifier: MIT
// The toolbar above the open design: file name and save state, the behaviour
// entry point and the check, simulate, verify and cancel controls.
import type { DesignsSides } from "./useDesignsSides";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import type { Scenario } from "../../src/shared/config";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import { basename, object } from "./app-helpers";
import { api } from "./api";
import { Slot } from "./Slots";
import { RunGroups, RunMenu, type RunQuestions } from "./RunMenu";
import { SaveByName } from "./SaveByName";
import { usePhone } from "./useCompactArchitecture";
import { withMod } from "./ui/keys";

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
  sides,
  file,
  modalOpen,
  saving,
  lastSave,
  dirty,
  frozen,
  entry,
  entries,
  hasNoEntry,
  selectedEntry,
  onEntry,
  tryOpen,
  onTryToggle,
  onScenario,
  scopes,
  scopeName,
  onScope,
  isStale,
  isStarting,
  hasFailed,
  onSave,
  onCompare,
  onRun,
  onCheckDeadlocks,
  connected,
  otherRun,
  cancellation,
}: {
  sides: DesignsSides;
  file: string;
  modalOpen: boolean;
  saving: boolean;
  lastSave: { path: string; newer: boolean } | null;
  dirty: boolean;
  frozen: boolean;
  entry: string;
  entries: SymbolView[];
  hasNoEntry: boolean;
  selectedEntry: SymbolView | undefined;
  onEntry: (name: string) => void;
  tryOpen: boolean;
  onTryToggle: () => void;
  onScenario: () => void;
  scopes: ReturnType<typeof useRunScopes>;
  scopeName: string | undefined;
  onScope: (name: string | undefined) => void;
  /** The file on disk changed since these edits began. */
  isStale: boolean;
  /** A check was asked for that is not under way yet. */
  isStarting: boolean;
  hasFailed: boolean;
  onSave: () => void;
  onCompare: () => void;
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
        <option value="">
          {hasNoEntry ? "No flow or machine" : "Select entry"}
        </option>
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
    [entry, entries, hasNoEntry, selectedEntry, onEntry],
  );
  // The list gives the focus back to the name it came from.
  const isListOpen = sides.over === "list";
  const chooser = useRef<HTMLButtonElement>(null);
  const wasListOpen = useRef(false);
  useLayoutEffect(() => {
    if (wasListOpen.current && !isListOpen) chooser.current?.focus();
    wasListOpen.current = isListOpen;
  }, [isListOpen]);
  const canRun = file && selectedEntry && connected && !scopes.needsScope;
  const questions: RunQuestions = {
    entry: selectedEntry,
    hasNone: hasNoEntry,
    canRun: !!canRun,
    scopes,
    scopeName,
    onScope,
    tryOpen,
    onTryToggle,
    onRun,
    onCheckDeadlocks,
    onScenario,
  };
  const isPhone = usePhone();
  // On a phone it takes the place of Check while this design is asked.
  const ownCancel = !!cancellation && !otherRun;
  const stop = cancellation && (
    <button
      ref={cancelButton}
      className="button stop"
      aria-label={
        otherRun
          ? `${cancellation.pending ? "Cancelling" : "Cancel"} run for ${otherRun.request.file}`
          : undefined
      }
      onClick={(event) => {
        // The second tap of two on Check is not meant for it.
        if (event.detail < 2) cancellation.cancel();
      }}
      aria-disabled={cancellation.pending}
    >
      <span className="stop-sign">■</span>
      <span className="stop-word">
        {cancellation.pending ? "Cancelling…" : " Cancel"}
      </span>
    </button>
  );
  return (
    <>
      <Slot name="where">
        <i
          className="unsaved-dot"
          data-on={dirty && !frozen ? "" : undefined}
          aria-hidden="true"
        />
        {/* Named for a screen reader in full; no hidden text, which reads
            as a clipped name. */}
        <h2
          className="current-file-name"
          title={file}
          aria-label={`Design editor: ${basename(file) || "Open a specification"}`}
        >
          {sides.isListBehind ? (
            <button
              type="button"
              ref={chooser}
              className="file-chooser"
              aria-expanded={isListOpen}
              onClick={() => sides.setOver("list")}
            >
              <span>{basename(file) || "Open a specification"}</span>
              <span aria-hidden="true">▾</span>
            </button>
          ) : (
            basename(file) || "Open a specification"
          )}
        </h2>
        {!frozen && file && (
          <SaveByName
            key={file}
            file={file}
            facts={{
              dirty,
              saving,
              isStale,
              hasFailed,
              saved: lastSave?.path === file ? lastSave : null,
            }}
            isQuiet={modalOpen}
            onSave={onSave}
            onCompare={onCompare}
          />
        )}
        {frozen && <span className="badge snapshot">Text of the check</span>}
      </Slot>
      <Slot name="actions">
        <div
          ref={controls}
          className="run-controls"
          role="group"
          aria-label="Design run controls"
          tabIndex={-1}
        >
          {!isPhone && (
            <>
              {entryPicker}
              <RunMenu {...questions} />
            </>
          )}
          {isPhone && ownCancel ? (
            stop
          ) : (
            <button
              className="button primary check-design"
              aria-label="Check design"
              aria-busy={isStarting || undefined}
              title={`Check design (${withMod("Enter")})`}
              onClick={() => onRun()}
              disabled={!file || !connected}
            >
              Check{" "}
              <kbd aria-hidden="true">
                {withMod("")}
                {/* Drawn, as not every font has it. */}
                <svg
                  viewBox="0 0 12 12"
                  width="12"
                  height="12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                >
                  <path d="M10 2.5v4H2.5M5 4L2.5 6.5 5 9" />
                </svg>
              </kbd>
            </button>
          )}
        </div>
      </Slot>
      <Slot name="run">{!(isPhone && ownCancel) && stop}</Slot>
      {isPhone && (
        <RunGroups
          {...questions}
          picker={entryPicker}
          isOpen={sides.over === "actions"}
          onDone={sides.closeOver}
        />
      )}
    </>
  );
}
