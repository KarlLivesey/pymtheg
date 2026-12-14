// SPDX-License-Identifier: MIT
// Applied scenario settings for simulation, verification and recovery.
import { useState } from "react";
import type {
  RunRequest,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import type { ScenarioSettings } from "./app-helpers";

export function canCopyScenario(
  { status, request }: StudioRun,
  file: string,
  entry: SymbolView,
) {
  // Imported reports have a synthetic request without the original settings.
  return (
    status === "completed" &&
    request.clientId !== "imported" &&
    (request.kind === "simulate" || request.kind === "verify") &&
    request.file === file &&
    request.entry === entry.id
  );
}

export function settingsOf(
  source: Pick<
    RunRequest,
    "seed" | "maxSteps" | "maxSamples" | "timeoutMs" | "scope"
  >,
): ScenarioSettings {
  return {
    seed: source.seed,
    maxSteps: source.maxSteps,
    maxSamples: source.maxSamples,
    timeoutMs: source.timeoutMs ?? null,
    scope: JSON.stringify(source.scope ?? {}, null, 2),
  };
}

export type ScenarioState = ReturnType<typeof useScenarioSettings>;

export function useScenarioSettings() {
  const [dialog, setDialog] = useState<{
      settings: ScenarioSettings;
      runId?: string;
    } | null>(null),
    [settings, setSettings] = useState<ScenarioSettings>({
      seed: "42",
      maxSteps: 12,
      maxSamples: 1000,
      timeoutMs: null,
      scope: "{}",
    }),
    [scenarioName, setScenarioName] = useState("");
  // Keep the name only while these exact settings are applied. A file
  // or entry change replaces the settings and clears the selection.
  const [applied, setApplied] = useState<{
    settings: ScenarioSettings;
    name: string | undefined;
    configHash: string | null;
    custom: ScenarioSettings;
  }>();
  const choice = applied?.settings === settings ? applied : undefined;
  // After a save, an older applied copy is itself a custom scope.
  function customSettings(configHash: string | null) {
    return choice?.configHash === configHash ? choice.custom : settings;
  }
  function applyScenario(
    next: ScenarioSettings,
    name: string | undefined,
    configHash: string | null,
    custom = customSettings(configHash),
  ) {
    setSettings(next);
    setApplied({
      settings: next,
      name,
      configHash,
      custom: name === undefined ? next : custom,
    });
  }
  return {
    choice,
    customSettings,
    applyScenario,
    settingsOpen: dialog !== null,
    initialSettings: dialog?.settings ?? settings,
    initialRunId: dialog?.runId,
    openScenario: () => setDialog({ settings }),
    draftFromRun: (run: StudioRun) => {
      setScenarioName("");
      setDialog({ settings: settingsOf(run.request), runId: run.id });
    },
    closeScenario: () => setDialog(null),
    draftScenario: (scope: string) => {
      setScenarioName("");
      setDialog({ settings: { ...settings, scope } });
    },
    settings,
    setSettings,
    scenarioName,
    setScenarioName,
  };
}
