// SPDX-License-Identifier: MIT
// The scenario dialog: behaviour-check limits and scope, project scenarios,
// saving a scenario to the project and reproducing it from the command line.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { scenario, projectConfig } from "../../src/shared/config";
import { exactInteger } from "../../src/shared/integer-json";
import type {
  ProjectView,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import { api } from "./api";
import { browsed } from "./useAddress";
import { CopyText } from "./CopyId";
import { object, scenarioLimits, type ScenarioSettings } from "./app-helpers";
import { ScopeEditor } from "./ScopeEditor";
import { readScope, scopeDraft, scopeProblems } from "./scenario-domains";
import { decodeUtf8 } from "../../src/shared/text";
import { ScenarioRunPicker } from "./ScenarioRunPicker";
import { scenarioCommands } from "./scenario-commands";
import {
  canCopyScenario,
  settingsOf,
  type ScenarioState,
} from "./useScenarioSettings";
import { Button } from "./ui/Button";
import { useStaysOpen } from "./ui/useStaysOpen";

// Keep invalid input in the draft. scenario() reports the offending limit.
function limit(text: string) {
  const literal = text.trim();
  return /^[\d.eE+-]+$/.test(literal) && exactInteger(literal)
    ? Number(literal)
    : NaN;
}

// Validate raw JSON, but keep unchanged values when editing guided examples.
function editableScope(value: string | Record<string, unknown>) {
  return typeof value === "string"
    ? { text: value, parsed: scopeDraft(value) }
    : { text: JSON.stringify(value, null, 2), parsed: value };
}

function draftOf(settings: ScenarioSettings) {
  return {
    ...settings,
    scope: editableScope(settings.scope),
    maxSteps: String(settings.maxSteps),
    maxSamples: String(settings.maxSamples),
    timeoutMs: String(settings.timeoutMs ?? ""),
  };
}

/** One that Back left: it is there when the dialog is opened again for the same
 * settings and entry. Escape and Close give it up. */
let left:
  | { from: ScenarioSettings; of: string; draft: ReturnType<typeof draftOf> }
  | undefined;
const keepLeft = (next: typeof left) => {
  left = next;
};

export function ScenarioDialog({
  runs,
  file,
  entry,
  selectedEntry,
  scenarioOperations,
  scenarios,
  configHash,
  scenarioState,
  checking,
  onChooseScenario,
  onApply,
  onConfigSaved,
  onClose,
}: {
  runs: StudioRun[];
  file: string;
  entry: string;
  selectedEntry: SymbolView | undefined;
  scenarioOperations: SymbolView[];
  scenarios: ProjectView["config"]["scenarios"];
  configHash: string | null;
  scenarioState: ScenarioState;
  checking: boolean;
  // Open a saved scenario's file and entry and check it.
  onChooseScenario: (
    file: string,
    entry: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  onApply: (settings: ScenarioSettings, name: string | undefined) => void;
  onConfigSaved: (
    config: ProjectView["config"],
    configHash: string | null,
  ) => void;
  onClose: () => void;
}) {
  const { applyScenario, choice, scenarioName, setScenarioName } =
    scenarioState;
  const unavailable = !!entry && !selectedEntry;
  const from = scenarioState.initialSettings,
    of = `${file}\n${entry}`;
  const [draft, setDraft] = useState(() =>
    left?.from === from && left.of === of ? left.draft : draftOf(from),
  );
  const went = useEffectEvent(() => keepLeft({ from, of, draft }));
  useEffect(() => {
    keepLeft(undefined);
    const back = () => went();
    window.addEventListener(browsed, back);
    return () => window.removeEventListener(browsed, back);
  }, []);
  const [settingsError, setSettingsError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const { close, waits } = useStaysOpen(isSaving, onClose);
  const selection = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState<{ path: string; name?: string }>();
  const [imported, setImported] = useState("");
  const [copied, setCopied] = useState({
    draft,
    runId: scenarioState.initialRunId,
  });
  const copiedRun =
    copied.draft === draft && copied.runId && selectedEntry
      ? runs.find(
          (run) =>
            run.id === copied.runId &&
            canCopyScenario(run, file, selectedEntry),
        )
      : undefined;
  const scopeInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => () => selection.current?.abort(), []);
  const [savedDraft, setSavedDraft] = useState<
    | {
        draft: typeof draft;
        name: string;
        configHash: string | null;
        savedAs?: string;
      }
    | undefined
  >(() =>
    choice?.name !== undefined &&
    choice.configHash === configHash &&
    scenarioState.initialSettings === choice.settings
      ? { draft, name: choice.name, configHash }
      : undefined,
  );
  const settings: ScenarioSettings = {
    ...draft,
    scope: draft.scope.text,
    maxSteps: limit(draft.maxSteps),
    maxSamples: limit(draft.maxSamples),
    timeoutMs: draft.timeoutMs.trim() ? limit(draft.timeoutMs) : null,
  };
  const scope = draft.scope.parsed;
  const editScope = useCallback((value: string | Record<string, unknown>) => {
    const scope = editableScope(value);
    setImported("");
    setSettingsError("");
    setDraft((current) => ({ ...current, scope }));
  }, []);
  const invalid = typeof scope === "string";
  function currentScenario() {
    return scenario({
      file,
      entry: entry || "local",
      ...scenarioLimits(settings),
      scope: readScope(scope, selectedEntry),
    });
  }
  function startLoading(next: NonNullable<typeof loading>) {
    selection.current?.abort();
    const controller = new AbortController();
    selection.current = controller;
    setLoading(next);
    setImported("");
    setSettingsError("");
    return controller.signal;
  }
  async function importScope(source: File) {
    if (!selectedEntry) return;
    const signal = startLoading({ path: source.name });
    try {
      if (source.size > 2 * 1024 * 1024)
        throw Error("Choose a scope file of at most 2 MiB.");
      const bytes = await source.arrayBuffer();
      if (signal.aborted) return;
      const scope = editableScope(decodeUtf8(bytes, source.name));
      readScope(scope.parsed, selectedEntry);
      setDraft({ ...draft, scope });
      setImported(source.name);
    } catch (error) {
      if (!signal.aborted) setSettingsError(String(error));
    } finally {
      if (!signal.aborted) setLoading(undefined);
    }
  }
  async function chooseScenario(name: string) {
    const chosen = scenarios[name];
    if (!chosen) return;
    const signal = startLoading({ path: chosen.file, name });
    const opened = await onChooseScenario(chosen.file, chosen.entry, signal);
    if (signal.aborted) return;
    setLoading(undefined);
    if (!opened) {
      setSettingsError(
        "Could not open " + chosen.file + ". Check the file and try again.",
      );
      return;
    }
    const loaded = settingsOf(chosen);
    // Loading a project scenario also switches the active file and entry.
    applyScenario(
      loaded,
      name,
      configHash,
      chosen.file === file && chosen.entry === entry
        ? undefined
        : { ...loaded, scope: "{}" },
    );
    const next = draftOf(loaded);
    setDraft(next);
    setSavedDraft({ draft: next, name, configHash });
  }
  async function saveScenario() {
    if (invalid) return;
    setIsSaving(true);
    try {
      const problems = scopeProblems(selectedEntry, scenarioOperations, scope);
      if (problems.length) throw Error(problems.join(" "));
      const saved = await api("scenario", {
        name: scenarioName,
        expectedHash: configHash,
        scenario: currentScenario(),
      });
      if (
        !object(saved) ||
        !(saved.hash === null || typeof saved.hash === "string")
      )
        throw Error("Invalid configuration response");
      const config = projectConfig(saved.config);
      onConfigSaved(config, saved.hash);
      setImported("");
      setSavedDraft({
        draft,
        name: scenarioName.trim(),
        configHash: saved.hash,
        savedAs: scenarioName,
      });
      setSettingsError("");
    } catch (e) {
      setSettingsError(String(e));
    } finally {
      setIsSaving(false);
    }
  }
  const saved =
    savedDraft?.draft === draft && savedDraft.configHash === configHash
      ? savedDraft
      : undefined;
  // The CLI treats a value starting with -- as the next option.
  const replayName =
    saved &&
    !saved.name.startsWith("--") &&
    scenarios[saved.name]?.file === file &&
    scenarios[saved.name]?.entry === entry
      ? saved.name
      : undefined;
  function replayCommands() {
    if (unavailable || invalid) return null;
    if (!entry) return <p>Select a flow or machine to see the commands.</p>;
    try {
      currentScenario();
    } catch (error) {
      return settingsError === String(error) ? null : (
        <p className="settings-error">{String(error)}</p>
      );
    }
    const commands = scenarioCommands(
      file,
      entry,
      settings,
      replayName,
      copiedRun?.request,
    );
    return (
      <>
        <p>
          Save the current source buffers first.{" "}
          {replayName
            ? "Run either command from the project folder."
            : "Download scenario.json into the project folder and run either command there."}
        </p>
        <h3>Simulate sampled traces</h3>
        <pre>{commands.simulate}</pre>
        <CopyText
          key={commands.simulate}
          text={commands.simulate}
          label="Copy simulate command"
          manualLabel="Copy simulate command manually"
          multiline
        />
        <h3>Verify the finite model</h3>
        <pre>{commands.verify}</pre>
        <CopyText
          key={commands.verify}
          text={commands.verify}
          label="Copy verify command"
          manualLabel="Copy verify command manually"
          multiline
        />
      </>
    );
  }
  function exportScope() {
    try {
      const { scope } = currentScenario();
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(scope, null, 2) + "\n"], {
          type: "application/json",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "scenario.json";
      link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setSettingsError(String(e));
    }
  }
  return (
    <div className="modal-backdrop">
      <div
        className="modal scenario-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="scenario-title"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (loading || unavailable || invalid || isSaving) return;
            try {
              const problems = scopeProblems(
                selectedEntry,
                scenarioOperations,
                scope,
              );
              if (problems.length) throw Error(problems.join(" "));
              currentScenario();
              onApply(settings, saved?.name);
            } catch (error) {
              setSettingsError(String(error));
            }
          }}
        >
          <span className="eyebrow">Reproducible exploration</span>
          <h2 id="scenario-title">Choose what to explore</h2>
          <p>
            Every result records its scope, assumptions and engine. Local checks
            do not need a scenario.
          </p>
          {Object.keys(scenarios).length > 0 && (
            <label>
              Project scenario
              <select
                aria-label="Project scenario"
                value={loading?.name ?? saved?.name ?? ""}
                onChange={(e) => void chooseScenario(e.target.value)}
              >
                <option value="" disabled>
                  Choose a saved scenario…
                </option>
                {Object.keys(scenarios).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          )}
          {loading && <p role="status">Opening {loading.path}…</p>}
          {!loading && unavailable && (
            <p role="status">
              {checking
                ? `Checking for ${entry} in ${file}…`
                : `${entry} is unavailable in ${file}. Choose another scenario or close this dialog and select a flow or machine.`}
            </p>
          )}
          <div inert={!!loading}>
            {selectedEntry && (
              <ScenarioRunPicker
                runs={runs}
                file={file}
                entry={selectedEntry}
                value={copiedRun?.id ?? ""}
                onCopy={(run) => {
                  const next = draftOf(settingsOf(run.request));
                  setDraft(next);
                  setCopied({ draft: next, runId: run.id });
                  setScenarioName("");
                  setSettingsError("");
                  setImported("");
                }}
              />
            )}
            <div className="scenario-grid">
              {(
                [
                  ["seed", "Seed"],
                  ["maxSteps", "Maximum steps"],
                  ["maxSamples", "Sampled traces"],
                  ["timeoutMs", "Time budget (ms, empty for none)"],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    aria-label={label}
                    className="text-input"
                    inputMode="numeric"
                    value={draft[key]}
                    onChange={(e) => {
                      setSettingsError("");
                      setDraft({ ...draft, [key]: e.target.value });
                    }}
                  />
                </label>
              ))}
            </div>
            {selectedEntry && (
              <>
                <input
                  hidden
                  ref={scopeInput}
                  type="file"
                  accept=".json,application/json"
                  onChange={(event) => {
                    const source = event.target.files?.[0];
                    event.target.value = "";
                    if (source) void importScope(source);
                  }}
                />
                <button
                  type="button"
                  className="text-link"
                  onClick={() => scopeInput.current?.click()}
                >
                  Import scope JSON
                </button>
                {imported && (
                  <p role="status">Loaded {imported} into this draft.</p>
                )}
              </>
            )}
            <ScopeEditor
              parsed={scope}
              entry={selectedEntry}
              operations={scenarioOperations}
              value={settings.scope}
              onChange={editScope}
            />
            <section className="save-scenario">
              <label>
                Save this scenario as
                <input
                  className="text-input"
                  aria-label="Scenario name"
                  value={scenarioName}
                  onChange={(e) => setScenarioName(e.target.value)}
                  placeholder="For example, small valid order"
                />
              </label>
              <button
                type="button"
                className="button secondary"
                disabled={unavailable || invalid || !scenarioName.trim()}
                onClick={(event) => {
                  if (event.currentTarget.form?.reportValidity())
                    void saveScenario();
                }}
              >
                Save scenario to project
              </button>
              {saved?.savedAs === scenarioName && (
                <p role="status">
                  Saved “{scenarioName.trim()}” in the project.
                </p>
              )}
            </section>
            <details>
              <summary>Reproduce from the command line</summary>
              {replayCommands()}
              <button
                type="button"
                className="button secondary"
                onClick={exportScope}
                disabled={invalid}
              >
                Download scenario.json
              </button>
            </details>
          </div>
          {settingsError && (
            <p role="alert" className="settings-error">
              {settingsError}
            </p>
          )}
          <div className="modal-actions">
            <Button reason={waits} onClick={close}>
              Close
            </Button>
            <Button
              type="submit"
              look="primary"
              reason={waits}
              disabled={!!loading || unavailable || invalid}
            >
              Apply scenario
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
