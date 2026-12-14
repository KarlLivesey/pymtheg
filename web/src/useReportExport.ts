// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";
import type { relativeFiles } from "../../src/reporting/report-paths";
import type { StudioRun } from "../../src/studio/protocol";
import { reportBatches, withRows } from "./report-batches";
import { runKind } from "./app-helpers";
import type { ExportRequest, ExportResponse } from "./report-export-worker";
import { reportImportLimit } from "./report-files";
import { useChanged } from "./useChanged";

function download(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

type ExportNotice = {
  message: string;
  retrySequence?: number | null;
};

export function useReportExport(
  current: StudioRun | null,
  original: boolean,
  includeSource: boolean,
  onFinish: () => void,
) {
  const active = useRef<Worker | null>(null);
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState<ExportNotice>();
  const runId = current?.id;

  function stop() {
    const worker = active.current;
    active.current = null;
    worker?.terminate();
  }
  // Permission to share sources and paths belongs to one selected run.
  useLayoutEffect(() => stop, [runId, original, includeSource]);
  if (useChanged([runId, original, includeSource])) {
    setProgress("");
    setNotice(undefined);
  }

  function finish(result?: ExportNotice) {
    onFinish();
    stop();
    setProgress("");
    setNotice(result);
  }

  function start(paths: ReturnType<typeof relativeFiles>, omitSource = false) {
    if (!current?.report || (!original && !paths) || active.current) return;
    const report = current.report;
    const withSource = includeSource && !omitSource;
    const suffix = omitSource ? "-no-source" : "";
    const name = `pymtheg-${runKind(current)}-${report.snapshot.id.slice(0, 8)}${suffix}.json`;
    setNotice(undefined);
    const failed = () =>
      finish({ message: "Could not prepare the report. Try exporting again." });
    try {
      const batches = reportBatches(report, withSource);
      const worker = new Worker(
        new URL("./report-export-worker.ts", import.meta.url),
        { type: "module" },
      );
      active.current = worker;
      function next() {
        let request: ExportRequest;
        const batch = batches.next();
        if (!batch.done) {
          const { rows, start, total } = batch.value;
          setProgress(
            `Preparing report · ${Math.floor((start / total) * 10) * 10}%`,
          );
          request = rows;
        } else {
          setProgress("Writing report…");
          request = {
            report: withRows(report),
            includeSource: withSource,
            paths: original ? undefined : paths,
          };
        }
        worker.postMessage(request);
      }
      worker.onerror = worker.onmessageerror = () => {
        if (active.current === worker) failed();
      };
      worker.onmessage = ({ data }: MessageEvent<ExportResponse>) => {
        if (active.current !== worker) return;
        try {
          if (data === "next") return next();
          if ("error" in data) return finish({ message: data.error });
          download(data.file, name);
          if (data.file.size <= reportImportLimit) return finish();
          finish({
            message: "This export exceeds 8 MiB. Studio cannot reopen it.",
            retrySequence: withSource ? current.sequence : null,
          });
        } catch {
          failed();
        }
      };
      next();
    } catch {
      failed();
    }
  }

  return {
    progress,
    notice: notice?.message,
    canOmitSource: !!current && notice?.retrySequence === current.sequence,
    start,
    cancel: () => finish(),
    dismiss: () => setNotice(undefined),
  };
}
