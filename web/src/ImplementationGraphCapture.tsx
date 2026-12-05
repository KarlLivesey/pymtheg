// SPDX-License-Identifier: MIT
import { ImplementationFilePicker } from "./ImplementationFilePicker";

/** Names a code version and chooses the source files to observe for it. */
export function ImplementationGraphCapture({
  label,
  onLabel: setLabel,
  files,
  onFiles: setFiles,
  runId,
  busy,
  ready,
  onCapture: capture,
}: {
  label: string;
  onLabel: (label: string) => void;
  files: string;
  onFiles: (files: string) => void;
  runId: string | undefined;
  busy: boolean;
  /** Whether the retained versions have loaded. */
  ready: boolean;
  onCapture: () => Promise<void>;
}) {
  return (
    <form
      className="implementation-capture"
      onSubmit={(e) => {
        e.preventDefault();
        void capture();
      }}
    >
      <h3>Observe existing source</h3>
      <p>
        Read selected TypeScript or JavaScript files without running them. Other
        language readers are not available yet.
      </p>
      <label>
        Version name
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          required
          maxLength={160}
        />
      </label>
      <ImplementationFilePicker value={files} onChange={setFiles} />
      <label>
        Source files, one project-relative path per line
        <textarea
          value={files}
          onChange={(e) => setFiles(e.target.value)}
          placeholder={"src/service.ts\nsrc/main.ts"}
          required
          rows={4}
        />
      </label>
      {runId && (
        <p>
          The currently checked design snapshot will be retained with this
          version.
        </p>
      )}
      <button
        className="button primary"
        disabled={busy || !ready || !files.trim()}
      >
        {busy ? "Capturing…" : "Read files and retain version"}
      </button>
    </form>
  );
}
