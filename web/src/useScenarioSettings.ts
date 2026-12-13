// SPDX-License-Identifier: MIT
// Applied scenario settings for simulation, verification and recovery.
import { useState } from "react";
import type { ScenarioSettings } from "./app-helpers";

export type ScenarioState = ReturnType<typeof useScenarioSettings>;

export function useScenarioSettings() {
  const [dialog, setDialog] = useState<ScenarioSettings | null>(null),
    [settings, setSettings] = useState<ScenarioSettings>({
      seed: "42",
      maxSteps: 12,
      maxSamples: 1000,
      timeoutMs: null,
      scope: "{}",
    }),
    [scenarioName, setScenarioName] = useState("");
  return {
    settingsOpen: dialog !== null,
    initialSettings: dialog ?? settings,
    openScenario: () => setDialog(settings),
    closeScenario: () => setDialog(null),
    draftScenario: (scope: string) => {
      setScenarioName("");
      setDialog({ ...settings, scope });
    },
    settings,
    setSettings,
    scenarioName,
    setScenarioName,
  };
}
