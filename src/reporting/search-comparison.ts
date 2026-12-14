// SPDX-License-Identifier: MIT
import type { Report } from "./report.js";

// Match exactly one result for the entry named by the report itself.
export function entryCheck(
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

export function searchDomain(report: Report) {
  const { requested } = report.session;
  if (requested !== "verify" && requested !== "simulate") return;
  const domain = entryCheck(report, "/state-domains");
  const method = requested === "simulate" ? "simulation" : "finite_model_check";
  if (domain?.analysisKind === "behaviour" && domain.method === method)
    return domain;
}

// The sampler hashes the original digits, including any leading zeroes.
export function recordedSeed(report: Report, domain = searchDomain(report)) {
  if (domain?.method !== "simulation") return;
  const seed = domain.scope.seed;
  if (!seed || !/^\d+$/.test(seed)) return;
  for (const result of report.results) {
    if (result.method === "simulation" && result.scope.seed !== seed) return;
  }
  return seed;
}

type SearchDifference = {
  previous: string | null;
  current: string | null;
} & ({ kind: "seed" } | { kind: "bound" | "toolVersion"; name: string });

function* changedFields(
  kind: "bound" | "toolVersion",
  before: Record<string, string> = {},
  after: Record<string, string> = {},
): Generator<SearchDifference> {
  for (const name of Object.keys(before)) {
    const previous = before[name]!;
    const current = Object.hasOwn(after, name) ? after[name]! : null;
    if (previous !== current) yield { kind, name, previous, current };
  }
  for (const name of Object.keys(after)) {
    if (!Object.hasOwn(before, name))
      yield { kind, name, previous: null, current: after[name]! };
  }
}

// An unavailable comparison differs from a pair with no recorded changes.
export function searchDifferences(previous: Report, current: Report) {
  if (previous.session.entry !== current.session.entry) return;
  const before = searchDomain(previous);
  const after = searchDomain(current);
  if (!before || !after) return;

  const oldSeed = recordedSeed(previous, before);
  const newSeed = recordedSeed(current, after);
  const changes = function* (): Generator<SearchDifference> {
    if (oldSeed && newSeed && oldSeed !== newSeed)
      yield { kind: "seed", previous: oldSeed, current: newSeed };
    yield* changedFields("bound", before.scope.bounds, after.scope.bounds);
    yield* changedFields(
      "toolVersion",
      before.toolVersions,
      after.toolVersions,
    );
  };
  return changes();
}
