// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { StudioRun } from "../../src/studio/protocol";
import { parseReportUpload } from "./report-files";

export function useReportImport(
  relative: (name: string) => string,
  onReady: (run: StudioRun) => void,
) {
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

  function onImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    event.currentTarget.value = "";
    stop();
    setReading("");
    if (file.size > 8 * 1024 * 1024) {
      setError("Report exceeds 8 MiB. Choose a smaller report.");
      return;
    }
    setError("");
    setReading(file.name);
    const reader = new FileReader();
    active.current = reader;
    reader.onprogress = ({ loaded }) => {
      if (active.current === reader && file.size)
        setReading(
          file.name + " · " + Math.floor((loaded * 100) / file.size) + "%",
        );
    };
    reader.onloadend = () => {
      if (active.current !== reader) return;
      active.current = null;
      setReading("");
      if (!(reader.result instanceof ArrayBuffer)) {
        setError(
          "Could not read " + file.name + ". Check the file and try again.",
        );
        return;
      }
      try {
        onReady(parseReportUpload(reader.result, file.name, relative));
      } catch (e) {
        setError("Could not import " + file.name + ". " + String(e));
      }
    };
    reader.readAsArrayBuffer(file);
  }

  const message = reading ? (
    <div className="message notice-message" role="status">
      <span>Reading report {reading}</span>
      <button
        onClick={() => {
          stop();
          setReading("");
        }}
      >
        Cancel import
      </button>
    </div>
  ) : error ? (
    <div className="message error-message" role="alert">
      <span>{error}</span>
      <button onClick={() => setError("")}>Dismiss</button>
    </div>
  ) : null;
  return { onImport, message };
}
