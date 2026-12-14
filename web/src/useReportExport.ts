// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";
import type { relativeFiles } from "../../src/reporting/report-paths";
import type { StudioRun } from "../../src/studio/protocol";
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

export function useReportExport(
  current: StudioRun | null,
  original: boolean,
  includeSource: boolean,
) {
  const active = useRef<Worker | null>(null);
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState("");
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
    setNotice("");
  }

  function finish(message = "") {
    stop();
    setProgress("");
    setNotice(message);
  }

  function start(paths: ReturnType<typeof relativeFiles>) {
    if (!current?.report || (!original && !paths) || active.current) return;
    const { results, diagnostics, dependencies, ...report } = current.report;
    const total = Math.max(
      results.length,
      diagnostics.length,
      dependencies.length,
    );
    const name = `pymtheg-${runKind(current)}-${report.snapshot.id.slice(0, 8)}.json`;
    let offset = 0;
    setNotice("");
    const failed = () =>
      finish("Could not prepare the report. Try exporting again.");
    try {
      const worker = new Worker(
        new URL("./report-export-worker.ts", import.meta.url),
        { type: "module" },
      );
      active.current = worker;
      function next() {
        let request: ExportRequest;
        if (offset < total) {
          const end = Math.min(offset + 128, total);
          setProgress(
            `Preparing report · ${Math.floor((offset / total) * 10) * 10}%`,
          );
          request = {
            results: results.slice(offset, end),
            diagnostics: diagnostics.slice(offset, end),
            dependencies: dependencies.slice(offset, end),
          };
          offset = end;
        } else {
          setProgress("Writing report…");
          request = {
            report,
            includeSource,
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
          if ("error" in data) return finish(data.error);
          download(data.file, name);
          finish(
            data.file.size > reportImportLimit
              ? "This export exceeds 8 MiB. Studio cannot reopen it." +
                  (includeSource ? " Try exporting without source text." : "")
              : "",
          );
        } catch {
          failed();
        }
      };
      next();
    } catch {
      failed();
    }
  }

  return { progress, notice, start, cancel: () => finish() };
}
