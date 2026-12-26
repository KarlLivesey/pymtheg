// SPDX-License-Identifier: MIT
// Small shared helpers for the Studio shell: value guards, display names,
// source paths and the call graph used to scope behaviour checks.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { object } from "../../src/shared/guards";
import type { Report } from "../../src/reporting/report";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";

export { object } from "../../src/shared/guards";

// Recorded states are immutable. Share the check across tabs without keeping
// an old run alive when its report leaves history.
const validTraceStates = new WeakMap<unknown[], boolean>();

export function hasTraceStates(
  witness: unknown,
): witness is { states: Record<string, unknown>[]; events?: unknown } {
  if (!object(witness)) return false;
  const states = witness.states;
  if (!Array.isArray(states) || !states.length) return false;
  const known = validTraceStates.get(states);
  if (known !== undefined) return known;
  const valid = states.every(object);
  validTraceStates.set(states, valid);
  return valid;
}
export const short = (id: string) => id.split("#").at(-1) ?? id;
/** The hash the server knows a file by, of its text. */
export const textHash = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));
/** "1 finding", "1,200 findings" */
export const counted = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
export const basename = (path: string) => path.split("/").at(-1) ?? path;
export function propertyOwnerId(propertyId: string) {
  const end = propertyId.indexOf("/", propertyId.lastIndexOf("#"));
  return end < 0 ? propertyId : propertyId.slice(0, end);
}
// Use the full history order even in pickers that omit the current run.
export function runPosition(runs: readonly StudioRun[], run: StudioRun) {
  const back = runs.findIndex((item) => item.id === run.id);
  if (back < 0) return "Outside history";
  if (back === 0) return "Latest";
  return back === 1 ? "1 run back" : `${back} runs back`;
}
// Reports may record requests outside Studio's command set.
export function studioKind(requested: string | undefined) {
  return requested === "check" ||
    requested === "simulate" ||
    requested === "verify"
    ? requested
    : undefined;
}
export function runKind(run: StudioRun) {
  return run.request.clientId === "imported"
    ? (studioKind(run.report?.session.requested) ?? "report")
    : run.request.kind;
}
// Worker messages mark the stage just completed. Describe what the run is
// doing next, since even "done" can precede a simulation or verification.
export function runProgress({ phase, request }: StudioRun) {
  switch (phase) {
    case "loading":
      return "Reading design files…";
    case "snapshot":
      return "Checking types…";
    case "partial":
      return "Analysing the design…";
    case "done":
      return "Preparing results…";
    case "preparing input controls":
      return "Preparing input controls…";
    case "backend":
      return request.kind === "simulate"
        ? "Sampling behaviour…"
        : "Exploring possible states…";
    case "failed":
      return "Reporting an error…";
    default:
      return "Run in progress…";
  }
}
export function machineCheckLabels({ request }: StudioRun) {
  const labels: string[] = [];
  if (request.cover) labels.push(`required event ${request.cover}`);
  if (request.deadlockFree) labels.push("deadlock check");
  return labels;
}
export function runDescription(run: StudioRun, separator = " · ") {
  const { request } = run;
  const imported = request.clientId === "imported";
  const kind = runKind(run);
  const parts = [imported ? `imported ${kind}` : kind];
  if (imported && run.importName) parts.push(run.importName);
  if (kind === "verify" || kind === "simulate") {
    const entry = run.report?.session.entry ?? request.entry;
    if (entry) parts.push(short(entry));
    if (kind === "verify") parts.push(...machineCheckLabels(run));
    else if (request.seed) parts.push(`seed ${request.seed}`);
  }
  if (!imported) parts.push(`revision ${request.revision}`);
  return parts.join(separator);
}
export function snapshotLabel(
  run: StudioRun,
  style: "short" | "detail" = "short",
) {
  const id = run.report?.snapshot.id;
  if (id && id !== "unavailable")
    return style === "detail" ? `Snapshot ${id.slice(0, 12)}` : id.slice(0, 8);
  return run.status === "running" ? runProgress(run) : "No snapshot";
}
export function comparisonLabel(runs: readonly StudioRun[], run: StudioRun) {
  return [
    runPosition(runs, run),
    basename(run.request.file),
    runDescription(run),
    run.status,
    snapshotLabel(run),
  ]
    .filter(Boolean)
    .join(" · ");
}
// Callees of each caller through call and rule dependencies.
export function callGraph(report: Report | null) {
  const outgoing = new Map<string, string[]>();
  for (const edge of report?.dependencies ?? [])
    if (edge.kind === "call" || edge.kind === "rule") {
      const list = outgoing.get(edge.from) ?? [];
      list.push(edge.to);
      outgoing.set(edge.from, list);
    }
  return outgoing;
}
// Operations reachable from an entry point.
export function reachableOperations(
  symbols: SymbolView[],
  outgoing: Map<string, string[]>,
  entryId: string | undefined,
) {
  const seen = new Set<string>(),
    queue = entryId ? [entryId] : [];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(outgoing.get(id) ?? []));
  }
  return symbols.filter((s) => s.kind === "op" && seen.has(s.id));
}
// Project-relative and absolute source paths; without a project root,
// names are kept as given.
export const absolutePath = (root: string | undefined, name: string) =>
  name.startsWith("/") ? name : `${root ?? ""}/${name}`;
export const relativePath = (root: string | undefined, name: string) =>
  root !== undefined && name.startsWith(root + "/")
    ? name.slice(root.length + 1)
    : name;
/** The first four are what a run found; the others are in More. */
export const analysisViews = [
  ["findings", "Findings"],
  ["trace", "Trace"],
  ["costs", "Work"],
  ["evidence", "Evidence"],
  ["structure", "Structure"],
  ["code", "Start the code"],
  ["history", "History"],
  ["compare", "Compare"],
] as const;
// Behaviour-check limits and scope as edited in the scenario dialog. A
// time budget is the user's choice: null (the default) sets none, so a
// result never depends on machine speed.
export type ScenarioSettings = {
  seed: string;
  maxSteps: number;
  maxSamples: number;
  timeoutMs: number | null;
  scope: string;
};
// The limits a run or a saved scenario takes from the settings.
export const scenarioLimits = (settings: ScenarioSettings) => ({
  seed: settings.seed,
  maxSteps: settings.maxSteps,
  maxSamples: settings.maxSamples,
  ...(settings.timeoutMs === null ? {} : { timeoutMs: settings.timeoutMs }),
});
// Offer a value as a downloaded, indented JSON file.
export function downloadJson(value: unknown, fileName: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
// Starts a check, simulation or verification of a source file.
export type RunCheck = (
  kind?: "check" | "simulate" | "verify",
  target?: string,
) => Promise<StudioRun | undefined>;

/** A check report's headline counts, as the analysis pane and the Overview
 * show them: design issues (errors), pending checks (results not complete)
 * and work estimates (cost results). */
export function reportCounts(report: Report | null) {
  return {
    /** Every finding, as the Findings tab's "All" lists them. */
    findings: report?.diagnostics.length ?? 0,
    /** Findings that are errors. */
    issues:
      report?.diagnostics.filter((d) => d.severity === "error").length ?? 0,
    pending:
      report?.results.filter((r) => r.completion !== "complete").length ?? 0,
    estimates:
      report?.results.filter((r) => r.analysisKind === "cost").length ?? 0,
  };
}
