// SPDX-License-Identifier: MIT
// Evidence report files: export the selected run's report and read an
// exported report back as a frozen, imported run.
import { decodeUtf8 } from "../../src/shared/text";
import type { StudioRun } from "../../src/studio/protocol";
import validateReport from "./generated/report.js";
import {
  reportExportJson,
  importedFiles,
  mapReportPaths,
  type relativeFiles,
} from "../../src/reporting/report-paths";
import { object, relativePath, runKind, studioKind } from "./app-helpers";
import { recordedSeed } from "../../src/reporting/search-comparison";
import { importedChecks } from "./report-checks";

export const reportImportLimit = 8 * 1024 * 1024;

const sessionStatus = {
  Completed: "completed",
  Cancelled: "cancelled",
  Failed: "failed",
} as const;

export function exportReport(
  run: StudioRun | null,
  includeSource: boolean,
  paths: ReturnType<typeof relativeFiles>,
) {
  if (!run?.report) return 0;
  const report = run.report;
  const json = reportExportJson(report, includeSource, paths, "json");
  const blob = new Blob([json], { type: "application/json" }),
    url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = `pymtheg-${runKind(run)}-${report.snapshot.id.slice(0, 8)}.json`;
  link.click();
  URL.revokeObjectURL(url);
  return blob.size;
}

export type ImportResult = { run: StudioRun } | { error: string };

export function importReport(
  bytes: ArrayBuffer,
  root: string | undefined,
  progress?: (stage: string) => void,
): ImportResult {
  try {
    return { run: parseReportUpload(bytes, root, progress) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Try a different report.",
    };
  }
}

function parseReportUpload(
  bytes: ArrayBuffer,
  root: string | undefined,
  progress?: (stage: string) => void,
): StudioRun {
  progress?.("Parsing");
  const text = decodeUtf8(bytes, "The file").replace(/^\uFEFF/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // A parser error can quote the contents of a file picked by mistake.
    throw Error(
      (text.trim() ? "Invalid JSON." : "The file is empty.") +
        " Choose a JSON report exported by Studio or the CLI.",
    );
  }
  const envelope =
    object(raw) && raw.format === "pymtheg.export/v1" ? raw : null;
  progress?.("Validating");
  const report = envelope ? envelope.report : raw;
  if (!validateReport(report))
    throw Error("This report does not match the Pymtheg evidence schema.");
  progress?.("Preparing");
  let imported = report;
  if (envelope?.sourcePaths === "relative") {
    const names = importedFiles(report.snapshot.files);
    try {
      imported = mapReportPaths(report, names);
    } catch {
      throw Error(
        "A portable report location could not be matched to the snapshot. Export the report again and retry.",
      );
    }
  }
  const r: StudioRun = {
    sequence: 1,
    id: crypto.randomUUID(),
    request: {
      clientId: "imported",
      revision: -1,
      file: relativePath(root, imported.snapshot.files[0]?.file ?? ""),
      buffers: {},
      // The synthetic request is never executed. Labels use the report.
      kind: studioKind(imported.session.requested) ?? "check",
      ...importedChecks(imported),
      entry: "",
      seed: recordedSeed(imported) ?? "",
      maxSteps: 1,
      maxSamples: 1,
    },
    status: sessionStatus[imported.session.state],
    phase: "finished",
    report: imported,
    symbols: [],
    error: null,
  };
  return r;
}
