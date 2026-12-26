// SPDX-License-Identifier: MIT
// The source pane: one design edited as text or as blocks, with the text
// editor's block menu, navigation and format actions, and the interface hint.
import type React from "react";
import { useMemo, useRef, useState } from "react";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import type { EditorOffsets } from "../../src/studio/editor-offsets";
import type { RangeDraft } from "../../src/studio/range-data";
import { BlockEditor } from "./BlockEditor";
import { blocks } from "./blocks";
import { Editor, type EditorActions } from "./Editor";
import { editorCompletions } from "./editor-completions";
import { useFindingNavigation } from "./finding-navigation";
import type { SourceRange } from "./run-navigation";
import { FaultMessage } from "./FaultMessage";
import { InterfaceHint } from "./InterfaceHint";
import { Slot } from "./Slots";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
type Range = SourceRange | null;

function lineCount(value: string) {
  let lines = 1;
  for (let i = value.indexOf("\n"); i >= 0; i = value.indexOf("\n", i + 1))
    lines++;
  return lines;
}

export function SourcePane({
  file,
  path,
  deleted,
  current,
  clientId,
  value,
  offsets,
  frozen,
  checkedText,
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
  symbols,
  hover,
  onChange,
  onCheck,
  onCheckNow,
  asked,
  onSave,
  onNavigate,
  onTrace,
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
  deleted: boolean;
  current: StudioRun | null;
  // Identifies runs started by this window.
  clientId: string;
  value: string;
  offsets: EditorOffsets;
  frozen: boolean;
  checkedText: string | undefined;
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

  symbols: SymbolView[];
  hover: (offset: number) => string | null;
  onChange: (text: string) => void;
  onCheck: () => void;
  /** As `onCheck`, by someone who waits for the answer. */
  onCheckNow: () => void;
  /** The run shown, if it was asked for. */
  asked: string | undefined;
  onSave: () => void;
  onNavigate: (offset: number, references: boolean) => void;
  onTrace: (propertyId: string) => void;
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
  const ownCheck = current?.request.clientId === clientId;
  const [edit, setEdit] = useState<{ value: string; lines: number } | null>(
    null,
  );
  const sourceSize = useMemo(() => {
    const lines = edit?.value === value ? edit.lines : lineCount(value);
    const lineLabel = lines === 1 ? "1 line" : `${lines} lines`;
    const characters =
      value.length === 1
        ? "1 character"
        : `${value.length.toLocaleString()} characters`;
    return `${lineLabel} · ${characters}`;
  }, [edit, value]);
  const findings = useFindingNavigation(
    editorMode === "text" && checkedCurrent ? current?.report : undefined,
    path,
    value,
    offsets,
    range,
    setRange,
  );
  const rows = findings?.rows,
    report = current?.report;
  const found = useMemo(
    () => (rows && report ? { findings: rows, report, asked } : undefined),
    [rows, report, asked],
  );
  // Another object for each time it is gone to.
  const going = findings?.selected;
  const goTo = useMemo(
    () => (range && going ? { finding: going } : null),
    [range, going],
  );
  const editorActions = useRef<EditorActions | null>(null);
  const blockPicker = useRef<HTMLDialogElement>(null);
  const [blockInsertion, setBlockInsertion] = useState<{
    serial: number;
    template: string;
    documentId: string;
  } | null>(null);
  return (
    <section className="source-pane">
      <Slot name="filter">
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
        </div>
        {editorMode === "text" && (
          <>
            <button
              type="button"
              className="button secondary"
              aria-haspopup="dialog"
              disabled={frozen}
              onClick={() => blockPicker.current?.showModal()}
            >
              Add a block
            </button>
            <dialog
              key={documentId}
              ref={blockPicker}
              className="block-picker"
              aria-labelledby="block-picker-title"
              onClick={(event) => {
                if (event.target === event.currentTarget)
                  event.currentTarget.close();
              }}
            >
              <div>
                <header>
                  <h2 id="block-picker-title">Insert a block</h2>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => blockPicker.current?.close()}
                  >
                    Cancel
                  </button>
                </header>
                <div className="block-options">
                  {blocks.map((block) => (
                    <button
                      key={block.name}
                      type="button"
                      className="block-option"
                      disabled={frozen}
                      onClick={() => {
                        blockPicker.current?.close();
                        setBlockInsertion((previous) => ({
                          serial: (previous?.serial ?? 0) + 1,
                          template: block.template,
                          documentId,
                        }));
                      }}
                    >
                      <strong>{block.title}</strong>
                      <span>{block.detail}</span>
                    </button>
                  ))}
                </div>
              </div>
            </dialog>
          </>
        )}
      </Slot>
      {!frozen && deleted && (
        <div className="message" role="status">
          This file was deleted on disk. Your editor copy is preserved.
          <button className="text-link" onClick={onReviewDeleted}>
            Review save options
          </button>
        </div>
      )}
      <div className="text-editor-container" hidden={editorMode !== "text"}>
        <Editor
          key={documentId}
          initialCursor={cursor}
          insertion={blockInsertion}
          onInsertionHandled={(serial) =>
            setBlockInsertion((old) => (old?.serial === serial ? null : old))
          }
          documentId={documentId}
          value={value}
          offsets={offsets}
          readonly={frozen}
          range={range}
          focusRange={!!range?.focus || !!findings?.selected}
          checkedText={checkedText}
          completions={(site) => editorCompletions(symbols, path, site)}
          onChange={(value, lines) => {
            setEdit({ value, lines });
            onChange(value);
          }}
          onCheck={onCheckNow}
          onSave={onSave}
          onNavigate={onNavigate}
          onFinding={findings?.total ? findings.move : undefined}
          found={found}
          goTo={goTo}
          onGoTo={(finding) => {
            const { start, end } = finding.span;
            setRange({ start, end, focus: true, finding: finding.span });
          }}
          faultMessage={(message, onClose) => (
            <FaultMessage
              message={message}
              isCurrent={message.report === report}
              onTrace={onTrace}
              onClose={onClose}
            />
          )}
          onCursor={setCursor}
          hover={hover}
          onActions={(actions) => {
            editorActions.current = actions;
          }}
        />
      </div>
      {editorMode === "text" && (
        <div className="pane-heading">
          <span>Specification</span>
          <div className="navigation-actions">
            <button
              className="text-link"
              onClick={() => editorActions.current?.find()}
            >
              Find in source
            </button>
            <button
              className="text-link"
              onClick={() => editorActions.current?.goToLine()}
            >
              Go to line
            </button>
            {!!findings?.total && (
              <>
                <button
                  className="text-link"
                  aria-keyshortcuts="Shift+F8"
                  onClick={() => editorActions.current?.finding(true)}
                >
                  Previous finding
                </button>
                <button
                  className="text-link"
                  aria-keyshortcuts="F8"
                  onClick={() => editorActions.current?.finding(false)}
                >
                  Next finding
                </button>
              </>
            )}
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
      {findings?.selected && findings.index !== undefined && (
        <span className="sr-only" role="status">
          Finding {findings.index + 1} of {findings.total} ·{" "}
          {findings.selected.code} · {findings.selected.message}
        </span>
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
      {frozen && checkedText === undefined && (
        <div className="source-empty">
          {current?.status === "running" && !current.report
            ? "Waiting for the run snapshot…"
            : "No source was recorded for this file."}
        </div>
      )}
      {frozen && checkedText === "" && (
        <div className="source-empty">
          This shared report contains no source text.
        </div>
      )}
      <div className="editor-footer">
        <span>{frozen ? "Frozen source · read only" : "Pymtheg design"}</span>
        <span>{sourceSize}</span>
      </div>
    </section>
  );
}
