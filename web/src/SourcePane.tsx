// SPDX-License-Identifier: MIT
// The source pane: one design edited as text or as blocks, with the text
// editor's block menu, navigation and format actions, and the interface hint.
import type React from "react";
import { useRef, useState } from "react";
import type {
  ProjectView,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import type { RangeDraft } from "../../src/studio/range-data";
import { BlockEditor } from "./BlockEditor";
import { blocks } from "./blocks";
import type { Editor as TextEditor } from "./Editor";
import { InterfaceHint } from "./InterfaceHint";

import { lazyView } from "./LazyView";

// The text editor (CodeMirror) is loaded when a design file is first
// shown, not with the first screen.
const Editor = lazyView("text editor", () =>
  import("./Editor").then((module) => module.Editor),
);
const editorFrame = (content: React.ReactNode) => (
  <div className="editor-loading">{content}</div>
);

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
type Range = { start: number; end: number } | null;

export function SourcePane({
  file,
  path,
  project,
  current,
  clientId,
  value,
  frozen,
  dirty,
  checkedCurrent,
  editorMode,
  setEditorMode,
  cursor,
  setCursor,
  range,
  setRange,
  auto,
  setAuto,
  onUnfreeze,
  completionSymbols,
  completionPath,
  hover,
  onChange,
  onCheck,
  onSave,
  onNavigate,
  onFormat,
  onReload,
  onReviewDeleted,
  hintSymbol,
  onEditInterface,
  rangeDrafts,
  setRangeDrafts,
  onInterface,
  onType,
  onResource,
  onOperation,
  onCreate,
  appliedFocus,
  onAppliedFocus,
}: {
  file: string;
  // Absolute path of the open file.
  path: string;
  project: ProjectView | null;
  current: StudioRun | null;
  // Identifies runs started by this window.
  clientId: string;
  value: string;
  frozen: boolean;
  dirty: boolean;
  // The checked snapshot holds the open buffer as it is now.
  checkedCurrent: boolean;
  editorMode: "text" | "blocks";
  setEditorMode: (mode: "text" | "blocks") => void;
  cursor: number;
  setCursor: (offset: number) => void;
  range: Range;
  setRange: SetState<Range>;
  auto: boolean;
  setAuto: (auto: boolean) => void;
  // Leave a frozen run snapshot for the editable buffer.
  onUnfreeze: () => void;

  completionSymbols: React.ComponentProps<
    typeof TextEditor
  >["completionSymbols"];
  completionPath: string;
  hover: (offset: number) => string | null;
  onChange: (text: string) => void;
  onCheck: () => void;
  onSave: () => void;
  onNavigate: (offset: number, references: boolean) => void;
  onFormat: () => void;
  onReload: () => void;
  onReviewDeleted: () => void;
  hintSymbol: () => SymbolView | undefined;
  onEditInterface: (() => void) | undefined;
  rangeDrafts: RangeDraft[];
  setRangeDrafts: SetState<RangeDraft[]>;
  onInterface: (symbolId: string) => void;
  onType: (symbolId: string) => void;
  onResource: (symbolId: string) => void;
  onOperation: (symbolId: string) => void;
  onCreate: () => void;
  appliedFocus:
    | { file: string; text: string; name?: string | undefined }
    | undefined;
  onAppliedFocus: () => void;
}) {
  // The edited document: the buffer, or the selected run's frozen snapshot.
  const documentId = `${path}:${frozen ? current?.id : "buffer"}`;
  const snapshot = current?.report?.snapshot.files.find((s) => s.file === path);
  const ownCheck = current?.request.clientId === clientId;
  const editorActions = useRef<{ undo: () => void; redo: () => void } | null>(
    null,
  );
  // Blocks chosen and not yet inserted, in order (the editor may still be
  // loading).
  const [blockInsertions, setBlockInsertions] = useState<
    { serial: number; template: string; documentId: string }[]
  >([]);
  const insertionSerial = useRef(0);
  return (
    <section className="source-pane">
      <div className="source-mode-bar">
        <div
          role="group"
          aria-label="Editor mode"
          className="source-mode-switch"
        >
          {/* One switch, not a second set of views: off edits the text,
              on edits the same file as blocks. */}
          <button
            role="switch"
            aria-checked={editorMode === "blocks"}
            className="mode-switch"
            onClick={() => {
              if (editorMode === "blocks") {
                setEditorMode("text");
                return;
              }
              setEditorMode("blocks");
              if (!ownCheck || !checkedCurrent) onCheck();
            }}
          >
            <span className="mode-switch-track" aria-hidden="true">
              <span className="mode-switch-thumb" />
            </span>
            Blocks
          </button>
          <button
            className="text-link"
            disabled={!dirty || frozen}
            onClick={onReload}
          >
            Revert to saved…
          </button>
        </div>
      </div>
      {!frozen &&
        project?.files.find((source) => source.path === file)?.exists ===
          false && (
          <div className="message" role="status">
            This file was deleted on disk. Your editor copy is preserved.
            <button className="text-link" onClick={onReviewDeleted}>
              Review save options
            </button>
          </div>
        )}
      <div className="text-editor-container" hidden={editorMode !== "text"}>
        <Editor
          frame={editorFrame}
          key={documentId}
          initialCursor={cursor}
          insertions={blockInsertions}
          onInsertionsHandled={(serial) =>
            setBlockInsertions((queued) =>
              queued.filter((insertion) => insertion.serial > serial),
            )
          }
          documentId={documentId}
          value={value}
          readonly={frozen}
          range={range}
          checkedText={snapshot?.text}
          completionSymbols={completionSymbols}
          completionPath={completionPath}
          onChange={onChange}
          onCheck={onCheck}
          onSave={onSave}
          onNavigate={onNavigate}
          onCursor={setCursor}
          hover={hover}
          onActions={(actions) => {
            editorActions.current = actions;
          }}
        />
      </div>
      {editorMode === "text" && (
        <div className="pane-heading">
          <span>SPECIFICATION</span>
          <div className="navigation-actions">
            <details className="block-menu">
              <summary>Add a block</summary>
              <div>
                {blocks.map((block) => (
                  <button
                    key={block.name}
                    className="block-option"
                    disabled={frozen}
                    onClick={(e) => {
                      const serial = ++insertionSerial.current;
                      setBlockInsertions((queued) => [
                        ...queued,
                        { serial, template: block.template, documentId },
                      ]);
                      e.currentTarget
                        .closest("details")
                        ?.removeAttribute("open");
                    }}
                  >
                    <strong>{block.title}</strong>
                    <span>{block.detail}</span>
                  </button>
                ))}
              </div>
            </details>

            <button className="text-link" disabled={frozen} onClick={onFormat}>
              Format
            </button>
            <button
              className="text-link"
              onClick={() => onNavigate(cursor, false)}
            >
              Definition
            </button>
            <button
              className="text-link"
              onClick={() => onNavigate(cursor, true)}
            >
              References
            </button>
            <button className="text-link" onClick={onReload}>
              Reload disk
            </button>
          </div>
          <div>
            {frozen ? (
              <button className="text-link" onClick={onUnfreeze}>
                Back to editing ↩
              </button>
            ) : (
              <label className="auto-label">
                <input
                  type="checkbox"
                  checked={auto}
                  onChange={(e) => setAuto(e.target.checked)}
                />{" "}
                Check as I edit
              </label>
            )}
          </div>
        </div>
      )}
      {editorMode === "text" && (
        <InterfaceHint
          symbol={hintSymbol()}
          {...(onEditInterface ? { onEdit: onEditInterface } : {})}
          current={checkedCurrent}
        />
      )}
      {editorMode === "blocks" && (
        <BlockEditor
          key={documentId}
          file={file}
          runId={
            current?.status === "completed" && ownCheck ? current.id : undefined
          }
          value={value}
          readonly={frozen}
          rangeDrafts={rangeDrafts}
          onRangeDrafts={setRangeDrafts}
          range={range}
          onChange={onChange}
          onCheck={onCheck}
          onText={(start) => {
            setEditorMode("text");
            if (start !== undefined) setRange({ start, end: start });
          }}
          onInterface={onInterface}
          onType={onType}
          onResource={onResource}
          onOperation={onOperation}
          onCreate={onCreate}
          appliedFocus={appliedFocus}
          onAppliedFocus={onAppliedFocus}
          onUndo={() => {
            editorActions.current?.undo();
            onCheck();
          }}
          onRedo={() => {
            editorActions.current?.redo();
            onCheck();
          }}
        />
      )}
      {frozen && snapshot && !snapshot.text && (
        <div className="source-empty">
          This shared report contains no source text.
        </div>
      )}
      <div className="editor-footer">
        <span>{frozen ? "Frozen source · read only" : "Pymtheg design"}</span>
        <span>
          {value.split("\n").length} lines · {value.length.toLocaleString()}{" "}
          characters
        </span>
      </div>
    </section>
  );
}
