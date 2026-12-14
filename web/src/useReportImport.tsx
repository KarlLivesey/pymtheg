// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { StudioRun } from "../../src/studio/protocol";
import { parseReportUpload } from "./report-files";

export function useReportImport(
  relative: (name: string) => string,
  onReady: (run: StudioRun) => void,
) {
  const projectButton = useRef<HTMLButtonElement>(null);
  const reportInput = useRef<HTMLInputElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const active = useRef<FileReader | null>(null);
  const [reading, setReading] = useState("");
  const [error, setError] = useState("");

  // abort() can dispatch loadend immediately. Retire the reader first.
  function stop() {
    const reader = active.current;
    active.current = null;
    reader?.abort();
  }
  useEffect(() => stop, []);

  function restoreFocus() {
    if (notice.current?.contains(document.activeElement))
      projectButton.current?.focus();
  }

  function dismiss() {
    restoreFocus();
    stop();
    setReading("");
    setError("");
  }

  function onImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    event.currentTarget.value = "";
    restoreFocus();
    stop();
    setReading("");
    if (file.size > 8 * 1024 * 1024) {
      setError("Report exceeds 8 MiB. Choose a smaller report.");
      return;
    }
    setError("");
    setReading("Reading report " + file.name);
    const reader = new FileReader();
    active.current = reader;
    reader.onprogress = ({ loaded }) => {
      if (active.current === reader && file.size)
        setReading(
          "Reading report " +
            file.name +
            " · " +
            Math.floor((loaded * 100) / file.size) +
            "%",
        );
    };
    reader.onloadend = async () => {
      if (active.current !== reader) return;
      if (!(reader.result instanceof ArrayBuffer)) {
        active.current = null;
        setReading("");
        setError(
          "Could not read " + file.name + ". Check the file and try again.",
        );
        return;
      }
      try {
        const run = await parseReportUpload(
          reader.result,
          relative,
          async (stage) => {
            setReading(stage + " report " + file.name);
            // Give the browser a turn to paint and handle cancellation.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            return active.current === reader;
          },
        );
        if (run && active.current === reader) {
          restoreFocus();
          onReady(run);
        }
      } catch (e) {
        if (active.current === reader) {
          const reason =
            e instanceof Error ? e.message : "Try a different report.";
          setError("Could not import " + file.name + ". " + reason);
        }
      } finally {
        if (active.current === reader) {
          active.current = null;
          setReading("");
        }
      }
    };
    reader.readAsArrayBuffer(file);
  }

  const message = reading ? (
    <div ref={notice} className="message notice-message" role="status">
      <span>{reading}</span>
      <button onClick={dismiss}>Cancel import</button>
    </div>
  ) : error ? (
    <div ref={notice} className="message error-message" role="alert">
      <span>{error}</span>
      <button onClick={dismiss}>Dismiss</button>
      <button onClick={() => reportInput.current?.click()}>
        Choose another report
      </button>
    </div>
  ) : null;
  return { projectButton, reportInput, onImport, message };
}
