// SPDX-License-Identifier: MIT
import {
  batchSize,
  reportRows,
  rowCount,
  withRows,
  type ReportRows,
} from "./report-batches";
import { importReport, type ImportResult } from "./report-files";

export type ImportMessage = ImportResult | { stage: string } | ReportRows;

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
  const report = result.run.report;
  const count = rowCount(report);
  for (let i = 0; i < count; i += batchSize) send(reportRows(report, i));
  send({ run: { ...result.run, report: withRows(report) } });
};
