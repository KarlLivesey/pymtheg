// SPDX-License-Identifier: MIT
// Applied scenario settings for simulation, verification and recovery.
import { useState } from "react";
import type { ScenarioSettings } from "./app-helpers";

export type ScenarioState = ReturnType<typeof useScenarioSettings>;

export function useScenarioSettings() {
  const [settingsOpen, setSettingsOpen] = useState(false),
    [settings, setSettings] = useState<ScenarioSettings>({
      seed: "42",
      maxSteps: 12,
      maxSamples: 1000,
      timeoutMs: null,
      scope: "{}",
    }),
    [scenarioName, setScenarioName] = useState("");
  return {
    settingsOpen,
    setSettingsOpen,
    settings,
    setSettings,
    scenarioName,
    setScenarioName,
  };
}
