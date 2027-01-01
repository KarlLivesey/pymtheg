// SPDX-License-Identifier: MIT
// The source pane: one design edited as text or as blocks, with the text
// editor's block menu, navigation and format actions, and the interface hint.
import type React from "react";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Finding } from "../../src/shared/finding";
import type { Span } from "../../src/shared/identity";
import type { Form, Side } from "../../src/studio/designs-layout";
import type { StudioRun, SymbolView } from "../../src/studio/protocol";
import type { EditorOffsets } from "../../src/studio/editor-offsets";
import type { RangeDraft } from "../../src/studio/range-data";
import { BlockEditor } from "./BlockEditor";
import { blocks } from "./blocks";
import {
  Editor,
  type CaretPlace,
  type EditHistory,
  type EditorActions,
} from "./Editor";
import { editorCompletions } from "./editor-completions";
import { useFindingNavigation } from "./finding-navigation";
import type { SourceRange } from "./run-navigation";
import { FaultMessage } from "./FaultMessage";
import { EditMenu } from "./EditMenu";
import { SourceLine } from "./SourceLine";
import { FindingRuler } from "./FindingRuler";
import { FindingSteps } from "./FindingSteps";
import { InStatusBar } from "./StatusBar";
import { Slot } from "./Slots";
import { Segmented } from "./ui/Segmented";
import { useTyping } from "./useTyping";
import { useModal } from "./ui/useModal";
import type { Over } from "../../src/studio/designs-layout";
import { linesSaidOf, SaidInFile, useSaidIn } from "./questions/SaidInFile";
import { threadOf } from "./questions/SaidRows";
import { keyOf, type SaidLines } from "./said-marks";

const noFindings: readonly Finding[] = [];
type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
type Range = SourceRange | null;

const editorModes = [
  ["text", "Text"],
  ["blocks", "Steps"],
] as const;

function lineCount(value: string) {
  let lines = 1;
  for (let i = value.indexOf("\n"); i >= 0; i = value.indexOf("\n", i + 1))
    lines++;
  return lines;
}

export function SourcePane({
  side,
  isOneSided,
  standsAt,
  onPlace,
  onAllFound,
  over,
  onOver,
  below,
  file,
  path,
  saidOf,
  deleted,
  current,
  clientId,
  value,
  offsets,
  frozen,
  checkedText,
  checkedCurrent,
  isUnstarted,
  editorMode,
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
  onJump,
  onTrace,
  onFormat,
  onReviewDeleted,
  hintSymbol,
  onEditInterface,
  rangeDrafts,
  askedRange,
  onRangeShown,
  setRangeDrafts,
  onInterface,
  onType,
  onResource,
  onOperation,
  onCreate,
  appliedFocus,
  onAppliedFocus,
}: {
  /** What is seen of the design. The tools of the text are there with it. */
  side: Side | "both";
  /** There is no room for both sides. */
  isOneSided: boolean;
  standsAt: (place: HTMLElement | null) => void;
  onPlace: (asked: Form) => void;
  /** To the list of all that was found. */
  onAllFound: () => void;
  /** What lies over the design. */
  over: Over | null;
  onOver: (over: Over | null) => void;
  /** The status bar where it has no place of its own: under the text. */
  below: ReactNode;
  file: string;
  // Absolute path of the open file.
  path: string;
  /** The file from the project's root, while its text is on the screen, and
   * another number whenever something may have been said of it. */
  saidOf: {
    file: string | null;
    round: string;
    /** Another whenever the file is another on the disk, as after a save:
     * the lines are found anew. */
    disk: string | null | undefined;
  };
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
  /** The check asked for last could not start. */
  isUnstarted: boolean;
  editorMode: Form;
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
  /** To a place in this file or another. */
  onJump: (span: Span) => void;
  onTrace: (propertyId: string) => void;
  onFormat: () => void;
  onReviewDeleted: () => void;
  hintSymbol: () => SymbolView | undefined;
  onEditInterface: (() => void) | undefined;
  rangeDrafts: RangeDraft[];
  /** The one to go to, by its key. */
  askedRange: string | undefined;
  onRangeShown: () => void;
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
  const lines = useMemo(
    () => (edit?.value === value ? edit.lines : lineCount(value)),
    [edit, value],
  );
  const [caret, setCaret] = useState<{
    documentId: string;
    place: CaretPlace;
  }>();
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
  /** The others of its line: they are told with it. */
  const besideIt = (finding: Finding) =>
    rows?.filter(({ span }) => {
      if (span === finding.span) return false;
      const [from, to] = [span.start, finding.span.start].sort((a, b) => a - b);
      return !/[\r\n]/.test(value.slice(from, to));
    }) ?? noFindings;
  // Another object for each time it is gone to.
  const going = findings?.selected;
  const goTo = useMemo(
    () => (range && going ? { finding: going } : null),
    [range, going],
  );
  const editorActions = useRef<EditorActions | null>(null);
  const said = useSaidIn(
      saidOf.file ? { file: saidOf.file } : null,
      saidOf.round,
    ),
    /** Where each stands, for the list; null while that is not open. */
    [saidAt, setSaidAt] = useState<SaidLines | null>(null),
    openSaid = () => setSaidAt(editorActions.current?.saidLines() ?? new Map());
  const saidOn = useMemo(
    () =>
      said && {
        disk: saidOf.disk,
        lines: said.items.flatMap((row) =>
          linesSaidOf(row).map((words) => ({
            question: row.question,
            words,
            isYours: !!row.waitsForYou,
          })),
        ),
      },
    [said, saidOf.disk],
  );
  const saidAgain = useEffectEvent(() => saidAt && openSaid());
  useEffect(() => void saidAgain(), [saidOn, value]);
  const picker = useModal(over === "block", () => onOver(null));
  const isTypingNow = useTyping(frozen) && editorMode === "text";
  const place =
    editorMode === "text" && caret?.documentId === documentId
      ? caret.place
      : undefined;
  /** What the editor of the open text can take back. */
  const [history, setHistory] = useState<EditHistory>();
  const goToFinding =
    findings?.total || place?.hasMark
      ? (backwards: boolean) => editorActions.current?.finding(backwards)
      : undefined;
  const [blockInsertion, setBlockInsertion] = useState<{
    serial: number;
    template: string;
    documentId: string;
  } | null>(null);
  function chooseMode(mode: Form) {
    onPlace(mode);
    if (mode === editorMode) return;
    if (mode === "blocks" && (!ownCheck || !checkedCurrent)) onCheck();
  }
  const editMenu = (
    <EditMenu
      actions={editorActions}
      frozen={frozen}
      symbol={hintSymbol()}
      isCurrent={checkedCurrent}
      auto={auto}
      onAuto={setAuto}
      onFormat={onFormat}
      onDefinition={() => onNavigate(cursor, false)}
      onReferences={() => onNavigate(cursor, true)}
      onEditInterface={onEditInterface}
      onFinding={goToFinding}
      over={over}
      onOver={onOver}
      history={history}
    />
  );
  return (
    <section className="source-pane">
      {side !== "results" && editorMode === "text" && editMenu}
      <dialog
        // The steps below have this file as their key. Two beside each other
        // with one key, and React leaves a copy behind each time.
        key={`picker ${documentId}`}
        {...picker}
        className="block-picker"
        aria-labelledby="block-picker-title"
      >
        <div>
          <header>
            <h2 id="block-picker-title">Insert a block</h2>
            <button
              type="button"
              className="text-link"
              onClick={() => onOver(null)}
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
                  picker.ref.current?.close();
                  onOver(null);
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
      {isOneSided && (
        <Slot name="views">
          <Segmented
            label="What is seen of the design"
            options={editorModes}
            // Behind the results neither is seen.
            value={side === "results" ? null : editorMode}
            onChange={chooseMode}
          />
        </Slot>
      )}
      {!isOneSided && (
        <Slot name="filter">
          <Segmented
            label="Editor mode"
            options={editorModes}
            value={editorMode}
            onChange={chooseMode}
          />
        </Slot>
      )}
      {!frozen && deleted && (
        <div className="message" role="status">
          This file was deleted on disk. Your editor copy is preserved.
          <button className="text-link" onClick={onReviewDeleted}>
            Review save options
          </button>
        </div>
      )}
      {editorMode === "text" && (
        <div className="text-stands">
          <div ref={standsAt} />
          <FindingSteps
            rows={rows}
            selected={findings?.selected}
            onStep={goToFinding}
            onAll={onAllFound}
          />
        </div>
      )}
      <div
        className="text-editor-container"
        hidden={editorMode !== "text"}
        // Every mark is of an earlier text then, and no check is on its way.
        data-older={(isUnstarted && !checkedCurrent) || undefined}
      >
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
          focusRange={
            !!range?.focus || (!!findings?.selected && !range?.isAlong)
          }
          checkedText={checkedText}
          completions={(site) => editorCompletions(symbols, path, site)}
          onChange={(value, lines) => {
            setEdit({ value, lines });
            onChange(value);
          }}
          onCheck={onCheckNow}
          onSave={onSave}
          onNavigate={onNavigate}
          said={saidOn}
          onSaid={(here) => {
            if (here.length === 1) location.hash = threadOf(here[0]!.question);
            else openSaid();
          }}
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
              others={besideIt(message.finding)}
              isCurrent={message.report === report}
              onTrace={onTrace}
              onClose={onClose}
            />
          )}
          onCursor={(offset, place) => {
            setCursor(offset);
            setCaret({ documentId, place });
          }}
          onHistory={setHistory}
          hover={hover}
          onActions={(actions) => {
            editorActions.current = actions;
          }}
        />
        <FindingRuler
          rows={rows}
          text={value}
          onGo={({ span }) =>
            setRange({
              ...{ start: span.start, end: span.end },
              ...{ focus: true, finding: span },
            })
          }
        />
      </div>
      {findings?.selected && findings.index !== undefined && (
        <span className="sr-only" role="status">
          Finding {findings.index + 1} of {findings.total} ·{" "}
          {findings.selected.code} · {findings.selected.message}
        </span>
      )}
      {editorMode === "blocks" && (
        <BlockEditor
          key={documentId}
          standsAt={standsAt}
          file={file}
          runId={
            current?.status === "completed" && ownCheck ? current.id : undefined
          }
          value={value}
          readonly={frozen}
          report={(ownCheck && checkedCurrent && report) || undefined}
          onTrace={onTrace}
          onJump={(span) => {
            onPlace("text");
            onJump(span);
          }}
          history={history}
          rangeDrafts={rangeDrafts}
          askedRange={askedRange}
          onRangeShown={onRangeShown}
          onRangeDrafts={setRangeDrafts}
          range={range}
          onChange={onChange}
          onCheck={onCheck}
          onText={(start) => {
            onPlace("text");
            if (start !== undefined) setRange({ start, end: start });
          }}
          onInterface={onInterface}
          onType={onType}
          onResource={onResource}
          onOperation={onOperation}
          onCreate={onCreate}
          appliedFocus={side === "results" ? undefined : appliedFocus}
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
      <InStatusBar>
        <SourceLine
          report={report}
          path={path}
          isCurrent={checkedCurrent}
          onFinding={goToFinding}
          place={place}
          typing={
            isTypingNow
              ? {
                  onUndo: history?.canUndo
                    ? () => editorActions.current?.undo()
                    : undefined,
                  onCheck: onCheckNow,
                }
              : undefined
          }
          lines={lines}
          frozen={frozen}
          auto={auto}
          onAuto={setAuto}
          onUnfreeze={onUnfreeze}
        />
        {said && !isTypingNow && (
          <SaidInFile
            said={said}
            isOpen={!!saidAt}
            onOpen={(isOpen) => (isOpen ? openSaid() : setSaidAt(null))}
            linesOf={(question, words) =>
              saidAt?.get(keyOf({ question, words })) ?? []
            }
            onGo={(line) => {
              if (line) editorActions.current?.toLine(line);
            }}
          />
        )}
      </InStatusBar>
      {below}
    </section>
  );
}
