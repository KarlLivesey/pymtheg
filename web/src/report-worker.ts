// SPDX-License-Identifier: MIT
import { reportBatches, withRows, type ReportRows } from "./report-batches";
import { importReport, type ImportResult } from "./report-files";

export type ImportMessage =
  | ImportResult
  | { stage: string }
  | { rows: ReportRows; progress: number };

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

  // Each worker imports one report. Wait for the page to append each batch
  // before copying another. Only the final message publishes the run.
  const report = result.run.report;
  const batches = reportBatches(report, true);
  const next = () => {
    const batch = batches.next();
    if (batch.done) {
      self.onmessage = null;
      return send({ run: { ...result.run, report: withRows(report) } });
    }
    const { rows, end, total } = batch.value;
    send({ rows, progress: end / total });
  };
  self.onmessage = next;
  next();
};
