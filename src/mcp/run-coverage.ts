// SPDX-License-Identifier: MIT
import { loadConfig } from "../project/config.js";
import type { AnalysisResult } from "../reporting/report.js";
import type { Scenario } from "../shared/config.js";
import { hash } from "../shared/identity.js";
import { textPage } from "./text-pages.js";

// Compare only this normalised scenario. Object order has no meaning, but
// array order can change the order of exploration and seeded samples.
function settingsHash(scenario: Scenario) {
  return hash(
    JSON.stringify(scenario, (_, value: unknown) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        return value;
      const fields = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(fields)
          .sort()
          .map((key) => [key, fields[key]]),
      );
    }),
  );
}

export function savedScenario(name: string, scenario: Scenario) {
  return { name, settingsHash: settingsHash(scenario) };
}

type Saved = ReturnType<typeof savedScenario>;

export async function scenarioStatus(root: string, saved: Saved) {
  try {
    const { config } = await loadConfig(root);
    if (!Object.hasOwn(config.scenarios, saved.name)) return "missing";
    return settingsHash(config.scenarios[saved.name]!) === saved.settingsHash
      ? "unchanged"
      : "changed";
  } catch {
    // Invalid project settings must not hide the captured evidence.
    return "unavailable";
  }
}

export function scenarioSummary(saved: Saved) {
  const name = textPage(saved.name, 0, 240);
  return {
    name: name.text,
    nameTruncated: name.nextOffset !== null,
    settingsHash: saved.settingsHash,
    status: "captured",
  };
}

export function coverage(root: string, search: AnalysisResult) {
  const { measurements, scope, assumptions, method } = search;
  // Keep complete assumptions only. read_run pages the rest.
  const preview: string[] = [];
  for (const assumption of assumptions) {
    if (preview.length === 5 || assumption.length > 512) break;
    preview.push(
      assumption.replaceAll(root + "/", "").replaceAll(root + "\\", ""),
    );
  }
  return {
    method,
    configurationHash: scope.configurationHash,
    settingsDigest: scope.settingsDigest,
    feasibleInputTuples: measurements.feasibleInputTuples ?? null,
    distinctStates: measurements.distinctStates ?? null,
    ...(method === "simulation"
      ? { samples: measurements.samples ?? null, seed: scope.seed }
      : {}),
    assumptions: preview,
    assumptionCount: assumptions.length,
  };
}
