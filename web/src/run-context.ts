// SPDX-License-Identifier: MIT
// Describe the selected evidence, which can be an older run even when a
// newer one exists. Never treat a file outside the snapshot as checked.
import { isBehaviourSearch } from "../../src/reporting/status";
import type { AnalysisResult } from "../../src/reporting/report";
import type { StudioRun } from "../../src/studio/protocol";
import { relativePath, runKind } from "./app-helpers";

// Read the selected report, even when the user has picked a different
// scope for the next run. Older reports may lack individual measurements.
function searchCounts(result: AnalysisResult | undefined) {
  if (!result) return [];
  const { feasibleInputTuples, samples, distinctStates } = result.measurements;
  function count(n: number | undefined, unit: string) {
    if (n === undefined || !Number.isSafeInteger(n) || n < 0) return;
    return n + " " + unit + (n === 1 ? "" : "s");
  }
  return [
    count(feasibleInputTuples, "feasible input combination"),
    result.method === "simulation" && count(samples, "sample"),
    count(distinctStates, "distinct state"),
  ];
}

export function machineCheckLabels({ request }: StudioRun) {
  return [
    request.cover && `required event ${request.cover}`,
    request.deadlockFree && "deadlock check",
  ].filter(Boolean);
}

export function runContext(
  run: StudioRun | null,
  root: string | undefined,
  buffers: Record<string, string>,
  clientId: string,
  historical: boolean,
) {
  if (!run?.report) return null;
  const { session, snapshot } = run.report;
  const imported = run.request.clientId === "imported";
  const previous = historical || session.staleFiles.length > 0;
  const count = snapshot.files.length;
  const target = session.entry
    ? relativePath(root, session.entry)
    : imported
      ? ""
      : run.request.file;
  const kind = runKind(run);
  const scope = [
    kind,
    target,
    ...machineCheckLabels(run),
    ...(kind === "verify" || kind === "simulate"
      ? searchCounts(run.report.results.find(isBehaviourSearch))
      : []),
    count + (count === 1 ? " file" : " files") + " in snapshot",
  ]
    .filter(Boolean)
    .join(" · ");
  if (!previous) return { scope, warning: null, detail: "" };
  if (imported)
    return {
      scope,
      warning: "Previous run",
      detail:
        "Imported report. Its recorded evidence has not been rerun in this session." +
        (snapshot.files.some((file) => file.text)
          ? ""
          : " No source text is available to inspect."),
    };

  // A restored draft is the source a recheck would use. Ignore files
  // that have not been loaded, and keep the run's own disk warnings.
  const changed = new Set(
    session.staleFiles.map((path) => relativePath(root, path)),
  );
  for (const checked of snapshot.files) {
    const path = relativePath(root, checked.file);
    if (Object.hasOwn(buffers, path) && buffers[path] !== checked.text)
      changed.add(path);
  }
  const edit = run.request.clientId === clientId && historical;
  const detail = edit
    ? "This result is from an earlier version of your edits."
    : "";
  if (changed.size) {
    const files = [...changed].slice(0, 3).join(", ");
    const rest = changed.size > 3 ? " and " + (changed.size - 3) + " more" : "";
    return {
      scope,
      warning: "Source changed",
      detail: [detail, files + rest].filter(Boolean).join(" "),
    };
  }
  return {
    scope,
    warning: "Previous run",
    detail: detail || "This result was recorded in another session.",
  };
}

export type RunContext = ReturnType<typeof runContext>;
