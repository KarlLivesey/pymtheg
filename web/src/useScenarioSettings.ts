// SPDX-License-Identifier: MIT
// Scenario settings for simulation and verification, and the scenario
// dialog's open state, error, and save-as name and confirmation.
import { useState } from "react";
import type { ScenarioSettings } from "./app-helpers";

export type ScenarioState = ReturnType<typeof useScenarioSettings>;

export function useScenarioSettings() {
  const [settingsOpen, setSettingsOpen] = useState(false),
    [settings, setSettings] = useState<ScenarioSettings>({
      seed: "42",
      maxSteps: 12,
      maxSamples: 1000,
      timeoutMs: 45000,
      scope: "{}",
    }),
    [settingsError, setSettingsError] = useState(""),
    [scenarioName, setScenarioName] = useState(""),
    [scenarioSaved, setScenarioSaved] = useState("");
  return {
    settingsOpen,
    setSettingsOpen,
    settings,
    setSettings,
    settingsError,
    setSettingsError,
    scenarioName,
    setScenarioName,
    scenarioSaved,
    setScenarioSaved,
  };
}
