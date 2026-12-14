// SPDX-License-Identifier: MIT
import { identity } from "../../src/shared/identity-values";
import type { RunRequest } from "../../src/studio/protocol";
import type { ScenarioSettings } from "./app-helpers";

function shellQuote(text: string) {
  return "'" + text.replaceAll("'", "'\"'\"'") + "'";
}

// The copied run's checks belong to Verify alone, never to the saved scope.
export function scenarioCommands(
  file: string,
  entry: string,
  settings: ScenarioSettings,
  replayName: string | undefined,
  copied: RunRequest | undefined,
) {
  const path = file.startsWith("--") ? "./" + file : file;
  function command(method: "simulate" | "verify") {
    const run = `${identity.cli} ${method} ${shellQuote(path)}`;
    if (replayName) return `${run} --scenario ${shellQuote(replayName)}`;
    const sampling =
      method === "simulate"
        ? ` --seed ${settings.seed} --max-steps ${settings.maxSteps} --max-samples ${settings.maxSamples}`
        : "";
    const timeout =
      settings.timeoutMs === null ? "" : ` --timeout ${settings.timeoutMs}ms`;
    return `${run} --entry ${shellQuote(path + "#" + entry)}${sampling}${timeout} --scope scenario.json`;
  }
  let verify = command("verify");
  if (copied?.kind === "verify") {
    if (copied.cover) verify += ` --cover ${shellQuote(copied.cover)}`;
    if (copied.deadlockFree) verify += " --deadlock-free";
  }
  return { simulate: command("simulate"), verify };
}
