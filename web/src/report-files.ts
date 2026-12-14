// SPDX-License-Identifier: MIT
// Evidence report files: export the selected run's report and read an
// exported report back as a frozen, imported run.
import { decodeUtf8 } from "../../src/shared/text";
import type { StudioRun } from "../../src/studio/protocol";
import { report as readReport } from "./api";
import {
  importedFiles,
  mapReportPaths,
  type relativeFiles,
} from "./report-paths";
import { object, runKind, studioKind } from "./app-helpers";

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
  if (!run?.report) return;
  const report = run.report;
  const exported = includeSource
    ? report
    : {
        ...report,
        snapshot: {
          ...report.snapshot,
          files: report.snapshot.files.map((file) => ({ ...file, text: "" })),
        },
      };
  const json = JSON.stringify(
    {
      format: "pymtheg.export/v1",
      containsSource: includeSource,
      ...(paths ? { sourcePaths: "relative" } : {}),
      report: paths ? mapReportPaths(exported, paths.names) : exported,
    },
    null,
    paths ? undefined : 2,
  );
  // Diagnostics and open-ended witness data can mention a local directory.
  // Refuse the export instead of silently altering that evidence.
  if (
    paths &&
    paths.prefix.length > 1 &&
    json.includes(JSON.stringify(paths.prefix).slice(1, -1))
  )
    throw Error(
      "The source directory still appears in the report. Review the evidence before exporting with original paths.",
    );
  const blob = new Blob([json], { type: "application/json" }),
    url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = `pymtheg-${runKind(run)}-${report.snapshot.id.slice(0, 8)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
export async function readReportUpload(
  upload: File,
  relative: (name: string) => string,
): Promise<StudioRun> {
  if (upload.size > 8 * 1024 * 1024) throw Error("Report exceeds 8 MiB.");
  const raw: unknown = JSON.parse(
    decodeUtf8(await upload.arrayBuffer(), upload.name).replace(/^\uFEFF/, ""),
  );
  const envelope =
    object(raw) && raw.format === "pymtheg.export/v1" ? raw : null;
  const report = readReport(envelope ? envelope.report : raw);
  const imported =
    envelope?.sourcePaths === "relative"
      ? mapReportPaths(report, importedFiles(report.snapshot.files))
      : report;
  const r: StudioRun = {
    sequence: 1,
    id: crypto.randomUUID(),
    request: {
      clientId: "imported",
      revision: -1,
      file: relative(imported.snapshot.files[0]?.file ?? ""),
      buffers: {},
      // The synthetic request is never executed. Labels use the report.
      kind: studioKind(imported.session.requested) ?? "check",
      entry: "",
      seed: "",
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
