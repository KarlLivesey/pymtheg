// SPDX-License-Identifier: MIT
import type { Report } from "../../src/reporting/report";
import { recordedEvents } from "./recorded-events";

// Match exactly one result for the entry named by the report itself.
function entryCheck(
  { session, results }: Report,
  suffix: "/state-domains" | "/deadlock-free",
) {
  if (session.state !== "Completed" || !session.entry) return;
  let match;
  for (const result of results) {
    if (!result.propertyId.endsWith(suffix)) continue;
    if (match || result.propertyId !== session.entry + suffix) return;
    match = result;
  }
  return match;
}

export function reportEvents(report: Report) {
  const { requested } = report.session;
  if (requested !== "verify" && requested !== "simulate") return;
  const domain = entryCheck(report, "/state-domains");
  const events = domain && recordedEvents(domain);
  if (events && events.sampled === (requested === "simulate")) return events;
}

// The sampler hashes the original digits, including any leading zeroes.
export function importedSeed(report: Report) {
  if (report.session.requested !== "simulate") return;
  const domain = entryCheck(report, "/state-domains");
  if (domain?.analysisKind !== "behaviour" || domain.method !== "simulation")
    return;
  const seed = domain.scope.seed;
  if (!seed || !/^\d+$/.test(seed)) return;
  for (const result of report.results) {
    if (result.method === "simulation" && result.scope.seed !== seed) return;
  }
  return seed;
}

// An export has no Studio request. Recover the check labels, even when
// deadlock freedom is unresolved. Only the report supplies the verdict.
export function importedChecks(report: Report) {
  if (report.session.requested !== "verify") return {};
  const cover = reportEvents(report)?.required?.row.name;
  const deadlock = entryCheck(report, "/deadlock-free");
  return {
    ...(cover ? { cover } : {}),
    ...(deadlock?.analysisKind === "behaviour" &&
    deadlock.method === "finite_model_check"
      ? { deadlockFree: true }
      : {}),
  };
}
