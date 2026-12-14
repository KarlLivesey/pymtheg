// SPDX-License-Identifier: MIT
import type { Report } from "../../src/reporting/report";
import {
  reportExportJson,
  type relativeFiles,
} from "../../src/reporting/report-paths";

type Rows = Pick<Report, "results" | "diagnostics" | "dependencies">;
export type ExportRequest =
  | Rows
  | {
      report: Omit<Report, keyof Rows>;
      paths: ReturnType<typeof relativeFiles>;
      includeSource: boolean;
    };
export type ExportResponse = "next" | { file: Blob } | { error: string };

// One worker builds one file. Acknowledge each batch before the page
// copies the next one, keeping the queue bounded during cancellation.
const rows: Rows = { results: [], diagnostics: [], dependencies: [] };
function send(response: ExportResponse) {
  self.postMessage(response);
}

self.onmessage = ({ data }: MessageEvent<ExportRequest>) => {
  if (!("report" in data)) {
    rows.results.push(...data.results);
    rows.diagnostics.push(...data.diagnostics);
    rows.dependencies.push(...data.dependencies);
    return send("next");
  }
  try {
    const json = reportExportJson(
      { ...data.report, ...rows },
      data.includeSource,
      data.paths,
      "json",
    );
    send({ file: new Blob([json], { type: "application/json" }) });
  } catch (error) {
    send({
      error: error instanceof Error ? error.message : "Try exporting again.",
    });
  }
};
