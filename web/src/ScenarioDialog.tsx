// SPDX-License-Identifier: MIT
// The scenario dialog: behaviour-check limits and scope, project scenarios,
// saving a scenario to the project and reproducing it from the command line.
import { useLayoutEffect, useRef, useState } from "react";
import { parseFlowScope } from "../../src/behaviour/flow-scope";
import { machineScope, scenario, projectConfig } from "../../src/shared/config";
import { identity as publicIdentity } from "../../src/shared/identity-values";
import type { ProjectView, SymbolView } from "../../src/studio/protocol";
import { api } from "./api";
import { object, scenarioLimits, type ScenarioSettings } from "./app-helpers";
import { ScopeEditor } from "./ScopeEditor";
import { scopeProblems } from "./scenario-domains";
import type { ScenarioState } from "./useScenarioSettings";

function draftOf(settings: ScenarioSettings) {
  return {
    ...settings,
    maxSteps: String(settings.maxSteps),
    maxSamples: String(settings.maxSamples),
    timeoutMs: String(settings.timeoutMs ?? ""),
  };
}

export function ScenarioDialog({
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
  onApply: (settings: ScenarioSettings) => void;
  onConfigSaved: (
    config: ProjectView["config"],
    configHash: string | null,
  ) => void;
  onClose: () => void;
}) {
  const { setSettings, scenarioName, setScenarioName } = scenarioState;
  const unavailable = !!entry && !selectedEntry;
  const [draft, setDraft] = useState(() =>
    draftOf(scenarioState.initialSettings),
  );
  const [settingsError, setSettingsError] = useState("");
  const selection = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState("");
  useLayoutEffect(() => () => selection.current?.abort(), []);
  const [savedDraft, setSavedDraft] = useState<{
    draft: typeof draft;
    name: string;
    configHash: string | null;
    savedAs?: string;
  }>();
  const settings: ScenarioSettings = {
    ...draft,
    maxSteps: Number(draft.maxSteps),
    maxSamples: Number(draft.maxSamples),
    timeoutMs: draft.timeoutMs.trim() ? Number(draft.timeoutMs) : null,
  };
  function currentScenario() {
    const current = scenario({
      file,
      entry: entry || "local",
      ...scenarioLimits(settings),
      scope: JSON.parse(settings.scope) as unknown,
    });
    if (selectedEntry?.kind === "machine" && selectedEntry.machineDomains)
      machineScope(current.scope, selectedEntry.machineDomains);
    if (selectedEntry?.kind === "flow") {
      const parsed = parseFlowScope(current.scope);
      if (typeof parsed === "string") throw Error(parsed);
    }
    return current;
  }
  async function chooseScenario(name: string) {
    const chosen = scenarios[name];
    if (!chosen) return;
    selection.current?.abort();
    const controller = new AbortController();
    selection.current = controller;
    setLoading(name);
    setSettingsError("");
    const opened = await onChooseScenario(
      chosen.file,
      chosen.entry,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    setLoading("");
    if (!opened) {
      setSettingsError(
        "Could not open " + chosen.file + ". Check the file and try again.",
      );
      return;
    }
    const loaded = {
      seed: chosen.seed,
      maxSteps: chosen.maxSteps,
      maxSamples: chosen.maxSamples,
      timeoutMs: chosen.timeoutMs ?? null,
      scope: JSON.stringify(chosen.scope, null, 2),
    };
    // Loading a project scenario also switches the active file and entry.
    setSettings(loaded);
    const next = draftOf(loaded);
    setDraft(next);
    setSavedDraft({ draft: next, name, configHash });
  }
  async function saveScenario() {
    try {
      const problems = scopeProblems(
        selectedEntry,
        scenarioOperations,
        settings.scope,
      );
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
      setSavedDraft({
        draft,
        name: scenarioName.trim(),
        configHash: saved.hash,
        savedAs: scenarioName,
      });
      setSettingsError("");
    } catch (e) {
      setSettingsError(String(e));
    }
  }
  const shellQuote = (text: string) =>
    "'" + text.replaceAll("'", "'\"'\"'") + "'";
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
  function command(method: "simulate" | "verify") {
    const path = file.startsWith("--") ? "./" + file : file;
    const run = `${publicIdentity.cli} ${method} ${shellQuote(path)}`;
    if (replayName) return `${run} --scenario ${shellQuote(replayName)}`;
    const sampling =
      method === "simulate"
        ? ` --seed ${settings.seed} --max-steps ${settings.maxSteps} --max-samples ${settings.maxSamples}`
        : "";
    const timeout =
      settings.timeoutMs === null ? "" : ` --timeout ${settings.timeoutMs}ms`;
    return `${run} --entry ${shellQuote(path + "#" + entry)}${sampling}${timeout} --scope scenario.json`;
  }
  function replayCommands() {
    if (unavailable) return null;
    if (!entry) return <p>Select a flow or machine to see the commands.</p>;
    try {
      currentScenario();
    } catch (error) {
      return settingsError === String(error) ? null : (
        <p className="settings-error">{String(error)}</p>
      );
    }
    return (
      <>
        <p>
          Save the current source buffers first.{" "}
          {replayName
            ? "Run either command from the project folder."
            : "Download scenario.json into the project folder and run either command there."}
        </p>
        <h3>Simulate sampled traces</h3>
        <pre>{command("simulate")}</pre>
        <h3>Verify the finite model</h3>
        <pre>{command("verify")}</pre>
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
            if (loading || unavailable) return;
            try {
              const problems = scopeProblems(
                selectedEntry,
                scenarioOperations,
                settings.scope,
              );
              if (problems.length) throw Error(problems.join(" "));
              currentScenario();
              onApply(settings);
            } catch (error) {
              setSettingsError(String(error));
            }
          }}
        >
          <span className="eyebrow">REPRODUCIBLE EXPLORATION</span>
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
                value={loading || saved?.name || ""}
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
          {loading && <p role="status">Opening {scenarios[loading]?.file}…</p>}
          {!loading && unavailable && (
            <p role="status">
              {checking
                ? `Checking for ${entry} in ${file}…`
                : `${entry} is unavailable in ${file}. Choose another scenario or close this dialog and select a flow or machine.`}
            </p>
          )}
          <div inert={!!loading}>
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
                    onChange={(e) =>
                      setDraft({ ...draft, [key]: e.target.value })
                    }
                  />
                </label>
              ))}
            </div>
            <ScopeEditor
              entry={selectedEntry}
              operations={scenarioOperations}
              value={settings.scope}
              onChange={(scope) => {
                setSettingsError("");
                setDraft({ ...draft, scope });
              }}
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
                disabled={unavailable || !scenarioName.trim()}
                onClick={() => void saveScenario()}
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
            <button
              type="button"
              className="button secondary"
              onClick={onClose}
            >
              Close
            </button>
            <button
              className="button primary"
              disabled={!!loading || unavailable}
            >
              Apply scenario
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
