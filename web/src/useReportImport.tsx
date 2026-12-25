// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { useChanged } from "./useChanged";
import type { StudioRun } from "../../src/studio/protocol";
import { appendRows, reportRows, withRows } from "./report-batches";
import {
  importReport,
  reportImportLimit,
  type ImportResult,
} from "./report-files";
import type { ImportMessage } from "./report-worker";
import { Button } from "./ui/Button";

type ImportJob = { reader: FileReader; worker?: Worker; previous: boolean };

export function useReportImport(
  root: string | undefined,
  currentId: string | undefined,
  baseline: string,
  onReady: (run: StudioRun, previous: boolean) => void,
) {
  const projectButton = useRef<HTMLButtonElement>(null);
  const reportInput = useRef<HTMLInputElement>(null);
  const previousInput = useRef<HTMLInputElement>(null);
  const previousButton = useRef<HTMLButtonElement>(null);
  const [previous, setPrevious] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  const active = useRef<ImportJob | null>(null);
  const [reading, setReading] = useState("");
  const [error, setError] = useState("");
  const [interrupted, setInterrupted] = useState(false);

  // abort() can dispatch loadend immediately. Retire the reader first.
  function stop() {
    const job = active.current;
    active.current = null;
    job?.reader.abort();
    job?.worker?.terminate();
  }
  useLayoutEffect(() => stop, []);
  // A new choice on either side supersedes a pending comparison import.
  useLayoutEffect(() => {
    if (active.current?.previous) stop();
  }, [currentId, baseline]);
  if (useChanged([currentId, baseline]) && previous) {
    if (reading) setInterrupted(true);
    setReading("");
    setError("");
  }

  function restoreFocus(asPrevious: boolean) {
    if (!notice.current?.contains(document.activeElement)) return;
    // Compare may have closed while the worker was reading the report.
    const opener = asPrevious ? previousButton.current : null;
    (opener ?? projectButton.current)?.focus();
  }

  function dismiss() {
    restoreFocus(previous);
    stop();
    setInterrupted(false);
    setReading("");
    setError("");
  }

  function onImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    const asPrevious = event.currentTarget === previousInput.current;
    setPrevious(asPrevious);
    event.currentTarget.value = "";
    restoreFocus(asPrevious);
    stop();
    setInterrupted(false);
    setReading("");
    if (file.size > reportImportLimit) {
      setError("Report exceeds 8 MiB. Choose a smaller report.");
      return;
    }
    setError("");
    setReading("Reading report " + file.name);
    const reader = new FileReader();
    const job: ImportJob = { reader, previous: asPrevious };
    active.current = job;
    reader.onprogress = ({ loaded }) => {
      if (active.current === job && file.size)
        setReading(
          "Reading report " +
            file.name +
            " · " +
            Math.floor((loaded * 100) / file.size) +
            "%",
        );
    };
    const finish = (result: ImportResult) => {
      if (active.current !== job) return;
      stop();
      setReading("");
      if ("error" in result) {
        setError("Could not import " + file.name + ". " + result.error);
      } else {
        restoreFocus(job.previous);
        onReady({ ...result.run, importName: file.name }, job.previous);
      }
    };
    reader.onloadend = () => {
      if (active.current !== job) return;
      const bytes = reader.result;
      if (!(bytes instanceof ArrayBuffer)) {
        finish({ error: "Could not read the file. Check it and try again." });
        return;
      }
      if (bytes.byteLength < 1024 * 1024) {
        finish(importReport(bytes, root));
        return;
      }
      const failed = () =>
        finish({ error: "Report processing failed. Reload Studio and retry." });
      try {
        const worker = new Worker(
          new URL("./report-worker.ts", import.meta.url),
          { type: "module" },
        );
        const rows = reportRows();
        job.worker = worker;
        worker.onmessage = ({ data }: MessageEvent<ImportMessage>) => {
          if (active.current !== job) return;
          if ("stage" in data) setReading(data.stage + " report " + file.name);
          else if ("rows" in data) {
            appendRows(rows, data.rows);
            const percent = Math.floor(data.progress * 10) * 10;
            setReading(
              percent === 100
                ? `Opening report ${file.name}`
                : `Loading report ${file.name} · ${percent}%`,
            );
            try {
              worker.postMessage("next");
            } catch {
              finish({
                error:
                  "Transfer interrupted. Choose the report again to retry.",
              });
            }
          } else {
            if ("run" in data && data.run.report)
              data.run.report = withRows(data.run.report, rows);
            finish(data);
          }
        };
        worker.onerror = failed;
        worker.onmessageerror = failed;
        worker.postMessage({ bytes, root }, [bytes]);
      } catch {
        failed();
      }
    };
    reader.readAsArrayBuffer(file);
  }

  // Keep focus on the same button when a failed or interrupted import
  // changes Cancel import to Dismiss. Tab then reaches the retry action.
  const text =
    reading ||
    error ||
    (interrupted && "Import cancelled because the comparison changed.");
  const message = text ? (
    <div
      ref={notice}
      className={error ? "message error-message" : "message notice-message"}
      role={error ? "alert" : "status"}
    >
      <span>{text}</span>
      <Button bar onClick={dismiss}>
        {reading ? "Cancel import" : "Dismiss"}
      </Button>
      {!reading && (
        <Button
          bar
          onClick={() =>
            (previous ? previousInput : reportInput).current?.click()
          }
        >
          {interrupted ? "Choose report again" : "Choose another report"}
        </Button>
      )}
    </div>
  ) : null;
  return {
    projectButton,
    reportInput,
    onImport,
    message,
    previousInput: (
      <input
        ref={previousInput}
        hidden
        type="file"
        accept=".json"
        onChange={onImport}
      />
    ),
    importPreviousButton: (
      <button
        ref={previousButton}
        className="text-link"
        onClick={() => previousInput.current?.click()}
      >
        Import previous report
      </button>
    ),
  };
}
