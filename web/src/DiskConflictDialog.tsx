// SPDX-License-Identifier: MIT
// The dialog shown when the open source changed or was deleted on disk:
// compare both versions, keep the buffer, save a separate copy, recreate the
// file or take the disk version.
import type { SourceBufferBases } from "../../src/studio/buffer-base";
import { sourceFileName } from "../../src/shared/identity-values";
import type { StudioFile } from "../../src/studio/protocol";
import { api, sourceFile as readSourceFile } from "./api";
import { basename } from "./app-helpers";
import { LinePreview } from "./LinePreview";
import * as bufferBase from "../../src/studio/buffer-base";

export function DiskConflictDialog({
  conflict: diskConflict,
  bufferBases,
  buffers,
  readBuffer,
  rangeDraftCount,
  copyPath,
  onCopyPath,
  onError,
  onNotice,
  onSaved,
  onUseDisk,
  onEdit,
  onClose,
}: {
  conflict: StudioFile;
  bufferBases: SourceBufferBases;
  buffers: Record<string, string>;
  // The latest buffer text, read when an action runs.
  readBuffer: (path: string) => string | undefined;
  rangeDraftCount: number;
  copyPath: string;
  onCopyPath: (path: string) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  onSaved: (saved: StudioFile, expectedHash: string | null) => void;
  onUseDisk: (disk: StudioFile) => void;
  onEdit: ((offset: number) => void) | undefined;
  onClose: () => void;
}) {
  const editorText = buffers[diskConflict.path];
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="disk-title"
      >
        <h2 id="disk-title">
          {diskConflict.exists === false
            ? "This file was deleted on disk"
            : diskConflict.hash ===
                bufferBase.expected(bufferBases, diskConflict.path, null)
              ? "Discard unsaved changes?"
              : "This file changed on disk"}
        </h2>
        <p>
          <code>{diskConflict.path}</code>
        </p>
        <p>
          {diskConflict.exists === false
            ? "Your editor copy is preserved. Save it separately, or recreate the original path if it is still free."
            : "Your editor buffer and the saved file are both preserved. Compare them before choosing which version to continue editing."}
        </p>
        {rangeDraftCount > 0 && (
          <p>
            {rangeDraftCount} unfinished range edit
            {rangeDraftCount === 1 ? "" : "s"} will be kept. Reverting the
            source does not discard these form drafts.
          </p>
        )}
        {diskConflict.exists !== false && editorText !== undefined && (
          <LinePreview
            path={diskConflict.path}
            previous={diskConflict.text}
            current={editorText}
            previousLabel="Disk"
            currentLabel="Editor"
            onEdit={onEdit}
          />
        )}
        {diskConflict.exists !== false && (
          <details>
            <summary>Compare disk version</summary>
            <pre className="disk-preview">{diskConflict.text}</pre>
          </details>
        )}
        <details>
          <summary>Compare unsaved editor version</summary>
          <pre className="disk-preview">{editorText ?? ""}</pre>
        </details>
        <label>
          Save my buffer as a new file
          <input
            className="text-input"
            aria-label="Save copy path"
            placeholder={sourceFileName("my-design-copy")}
            value={copyPath}
            onChange={(e) => onCopyPath(e.target.value)}
          />
        </label>
        <button
          className="button secondary"
          disabled={!copyPath.trim()}
          onClick={() =>
            void api("save", {
              path: sourceFileName(copyPath),
              text: readBuffer(diskConflict.path) ?? "",
              expectedHash: null,
            })
              .then(() => {
                onError("");
                onNotice(
                  "Saved a separate copy; the external file is unchanged.",
                );
                onClose();
                onCopyPath("");
              })
              .catch((e) => onError(String(e)))
          }
        >
          Save separate copy
        </button>
        <div className="modal-actions">
          <button className="button secondary" onClick={onClose}>
            Keep my buffer
          </button>
          {diskConflict.exists === false ? (
            <button
              className="button primary"
              onClick={() =>
                void api("save", {
                  path: diskConflict.path,
                  text: readBuffer(diskConflict.path) ?? "",
                  expectedHash: null,
                })
                  .then((raw) => {
                    const saved = readSourceFile(raw);
                    bufferBase.loaded(bufferBases, saved.path, saved.hash);
                    onSaved(saved, saved.hash);
                    onError("");
                    onNotice("Recreated " + basename(diskConflict.path));
                    onClose();
                  })
                  .catch((error) => onError(String(error)))
              }
            >
              Save to this path again
            </button>
          ) : (
            <button
              className="button primary"
              onClick={() => {
                onUseDisk(diskConflict);
              }}
            >
              {diskConflict.hash ===
              bufferBase.expected(bufferBases, diskConflict.path, null)
                ? "Discard edits and use saved version"
                : "Use disk version"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
