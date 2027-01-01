// SPDX-License-Identifier: MIT
// Describe the selected evidence, which can be an older run even when a
// newer one exists. Never treat a file outside the snapshot as checked.
import { isBehaviourSearch } from "../../src/reporting/status";
import type { AnalysisResult } from "../../src/reporting/report";
import type { StudioRun } from "../../src/studio/protocol";
import {
  machineCheckLabels,
  relativePath,
  runKind,
  short,
} from "./app-helpers";

// Read the selected report, even when the user has picked a different
// scope for the next run. Older reports may lack individual measurements.
function searchCounts(result: AnalysisResult | undefined) {
  if (!result) return [];
  const { feasibleInputTuples, distinctStates } = result.measurements;
  function count(n: number | undefined, unit: string) {
    if (n === undefined || !Number.isSafeInteger(n) || n < 0) return;
    return n + " " + unit + (n === 1 ? "" : "s");
  }
  return [
    count(feasibleInputTuples, "feasible input combination"),
    count(distinctStates, "distinct state"),
  ];
}

/** The files a run read that are another by now: on disk, whoever changed them,
 * or in the text that is open and not saved. */
export function changedSince(
  run: StudioRun,
  root: string | undefined,
  buffers: Record<string, string>,
  /** Those that are another on disk since. */
  changedNow: readonly string[] = [],
): ReadonlySet<string> {
  const { session, snapshot } = run.report!;
  const changed = new Set(
    [...session.staleFiles, ...changedNow].map((path) =>
      relativePath(root, path),
    ),
  );
  // A restored draft is the source a recheck would use. Ignore files
  // that have not been loaded, and keep the run's own disk warnings.
  for (const checked of snapshot.files) {
    const path = relativePath(root, checked.file);
    if (Object.hasOwn(buffers, path) && buffers[path] !== checked.text)
      changed.add(path);
  }
  return changed;
}

/** "Changed since: lib.pym." */
export function changedWords(changed: readonly string[]) {
  if (!changed.length) return "";
  const rest = changed.length > 3 ? ` and ${changed.length - 3} more` : "";
  return `Changed since: ${changed.slice(0, 3).join(", ")}${rest}.`;
}

export function runContext(
  run: StudioRun | null,
  root: string | undefined,
  buffers: Record<string, string>,
  clientId: string,
  historical: boolean,
  /** The files it read that are another on disk since. */
  changedNow: readonly string[] = [],
) {
  if (!run?.report) return null;
  const { session, snapshot } = run.report;
  const imported = run.request.clientId === "imported";
  const count = snapshot.files.length;
  const kind = runKind(run);
  const file = imported ? "" : run.request.file;
  const scope = [
    kind !== "check" && kind,
    session.entry && short(session.entry),
    ...machineCheckLabels(run),
    ...(kind === "verify" || kind === "simulate"
      ? searchCounts(run.report.results.find(isBehaviourSearch))
      : []),
    count > 1 && `${count} files checked`,
  ]
    .filter(Boolean)
    .join(" · ");
  const isEdited = run.request.clientId === clientId && historical;
  // One's own edit is told by the sentence itself.
  const changed = imported
    ? []
    : [...changedSince(run, root, buffers, changedNow)].filter(
        (path) => !isEdited || path !== run.request.file,
      );
  const told = { file, scope, changed, isEdited: isEdited && !imported };
  const previous =
    historical || session.staleFiles.length > 0 || changedNow.length > 0;
  if (!previous) return { ...told, warning: null, detail: "" };
  if (imported)
    return {
      ...told,
      warning: "Previous run",
      detail:
        "Imported report. Its recorded evidence has not been rerun in this session." +
        (snapshot.files.some((file) => file.text)
          ? ""
          : " No source text is available to inspect.") +
        (run.passedOver
          ? " A later Pymtheg wrote it: what this version does not know is not shown."
          : ""),
    };

  if (changed.length)
    return {
      ...told,
      warning: "Source changed",
      detail: changedWords(changed),
    };
  return {
    ...told,
    warning: "Previous run",
    detail: isEdited ? "" : "This result was recorded in another session.",
  };
}

export type RunContext = ReturnType<typeof runContext>;
