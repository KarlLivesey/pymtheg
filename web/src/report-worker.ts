// SPDX-License-Identifier: MIT
import type { Report } from "../../src/reporting/report";
import { importReport, type ImportResult } from "./report-files";

export type ImportMessage =
  | ImportResult
  | { stage: string }
  | { results: Report["results"]; diagnostics: Report["diagnostics"] };

function send(message: ImportMessage) {
  self.postMessage(message);
}

self.onmessage = ({
  data,
}: MessageEvent<{ bytes: ArrayBuffer; root: string | undefined }>) => {
  const result = importReport(data.bytes, data.root, (stage) =>
    send({ stage }),
  );
  if ("error" in result || !result.run.report) return send(result);

  // Deliver large lists in separate tasks so deserializing the report does
  // not monopolize the UI thread. Only the last message publishes the run.
  const { results, diagnostics } = result.run.report;
  const batch = 128;
  const count = Math.max(results.length, diagnostics.length);
  for (let i = 0; i < count; i += batch)
    send({
      results: results.slice(i, i + batch),
      diagnostics: diagnostics.slice(i, i + batch),
    });
  send({
    run: {
      ...result.run,
      report: { ...result.run.report, results: [], diagnostics: [] },
    },
  });
};
