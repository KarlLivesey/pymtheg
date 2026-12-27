// SPDX-License-Identifier: MIT
// The run, small at the top right: one mark with the file and how it stands,
// and a menu of what can be done with it. In Designs it shows only a run
// other than the one on the screen; the toolbar there tells of its own.
import { type RefObject, useMemo, useState } from "react";
import { reportStatus } from "../../src/reporting/status";
import type { StudioRun } from "../../src/studio/protocol";
import type { useRunCancellation } from "./WorkspaceToolbar";
import { findingsByFile, questionsOf } from "../../src/shared/design-findings";
import { basename, relativePath, runProgress } from "./app-helpers";
import { Menu, type MenuAction } from "./ui/Menu";
import type { ShownState } from "./ui/state";
import { useFocusOnRemoval } from "./useFocusOnRemoval";

const kinds = {
  check: "Check",
  simulate: "Simulation",
  verify: "Verification",
};

// Remembers just the ID of the run seen in progress in this view, without
// keeping a report alive after it leaves History.
/** A check that could not be started, and why. */
export interface NotStarted {
  kind: StudioRun["request"]["kind"];
  file: string;
  reason: string;
}

export function RunMark({
  notStarted,
  onSeen,
  onDesigns,
  active,
  runs,
  root,
  editor,
  cancellation,
  onOpen,
}: {
  notStarted: NotStarted | null;
  onSeen: () => void;
  onDesigns: () => void;
  active: StudioRun | undefined;
  runs: StudioRun[];
  root: string | undefined;
  editor:
    | {
        selectedId: string | undefined;
        content: RefObject<HTMLDivElement | null>;
        /** The run at work is not the one the editor shows. */
        other: boolean;
      }
    | undefined;
  cancellation: ReturnType<typeof useRunCancellation>;
  onOpen: (run: StudioRun, tab: "findings" | "compare") => void;
}) {
  const box = useFocusOnRemoval(editor?.content);
  const [seen, setSeen] = useState(active?.id);
  if (active && active.id !== seen) setSeen(active.id);
  if (!active && seen && seen === editor?.selectedId) setSeen(undefined);
  const run = active
    ? editor && !editor.other
      ? undefined
      : active
    : runs.find((item) => item.id === seen && item.id !== editor?.selectedId);
  const report = run?.status === "completed" ? run.report : null;
  const outcome = useMemo(() => report && reportStatus(report), [report]);
  const { open, beside } = useMemo(
    () =>
      run && report ? countsOf(run, report, root) : { open: 0, beside: 0 },
    [run, report, root],
  );
  if (notStarted && !active)
    return (
      <Mark
        box={box}
        whole={`${kinds[notStarted.kind]} of ${notStarted.file} could not start. ${notStarted.reason}`}
        file={basename(notStarted.file)}
        mark={{ mark: "unchecked", word: "not started", tone: "look" }}
        items={[
          { label: "Go to the design", onSelect: onDesigns },
          { label: "Dismiss run status", onSelect: onSeen },
        ]}
      />
    );
  if (!run || run.status === "superseded") return null;
  const file = basename(run.request.file);
  const said = active
    ? runProgress(active)
    : report
      ? open
        ? `${open} open`
        : beside
          ? `${beside} in other files`
          : "nothing open"
      : run.status;
  const mark: ShownState = active
    ? { mark: "planned", word: said, tone: "" }
    : report && !open && !beside
      ? { mark: "built", word: said, tone: "good" }
      : { mark: "unchecked", word: said, tone: "look" };
  const items: MenuAction[] = cancellation
    ? [
        {
          label: cancellation.pending ? "Cancelling…" : "Cancel design run",
          disabled: cancellation.pending,
          onSelect: cancellation.cancel,
        },
      ]
    : [
        { label: "Inspect run", onSelect: () => onOpen(run, "findings") },
        ...(run.report
          ? [{ label: "Compare run", onSelect: () => onOpen(run, "compare") }]
          : []),
        { label: "Dismiss run status", onSelect: () => setSeen(undefined) },
      ];
  const whole = `${kinds[run.request.kind]} of ${run.request.file}: ${active ? said : (outcome ?? run.status)}${open && beside ? `, ${open} open here and ${beside} in other files` : ""}`;
  return <Mark box={box} whole={whole} file={file} mark={mark} items={items} />;
}

/** What is open in the file, as Home counts it, and what a check met in the
 * files beside it. What running a flow or machine found is its file's. */
function countsOf(
  { request }: StudioRun,
  report: NonNullable<StudioRun["report"]>,
  root: string | undefined,
) {
  const relative = (path: string) => relativePath(root, path);
  const file = relative(request.file);
  let here = 0,
    beside = 0;
  for (const [of, ids] of findingsByFile(report, relative))
    if (of === file || request.kind !== "check") here += ids.size;
    else beside += ids.size;
  // Samples leave everything open.
  if (request.kind !== "simulate")
    here += questionsOf(report, file, relative).open.size;
  return { open: here, beside };
}

/** A slate is a record. How a check went has a sign of its own: passed, to be
 * looked at, or on its way. */
const RunSign = ({ tone }: { tone: ShownState["tone"] }) => (
  <svg
    className={`run-sign ${tone}`.trim()}
    viewBox="0 0 14 14"
    width="14"
    height="14"
    aria-hidden="true"
  >
    {tone === "good" ? (
      <path d="M2.5 7.4l3 3 6-6.6" />
    ) : tone === "look" ? (
      <circle cx="7" cy="7" r="3" />
    ) : (
      <circle cx="7" cy="7" r="4.6" strokeDasharray="3 2" />
    )}
  </svg>
);

function Mark({
  box,
  whole,
  file,
  mark,
  items,
}: {
  box: ReturnType<typeof useFocusOnRemoval>;
  /** All of it in words, for assistive technology and the tooltip. */
  whole: string;
  file: string;
  mark: ShownState;
  items: MenuAction[];
}) {
  return (
    <div className="run-mark" ref={box}>
      <span className="sr-only" role="status">
        {whole}
      </span>
      <Menu
        ariaLabel={whole}
        className="button quiet in-bar"
        title={whole}
        label={
          <span className="run-said">
            <RunSign tone={mark.tone} />
            {/* Where there is little room the name is cut, not the outcome. */}
            <span className="run-mark-file">{file}:</span>
            <span className="run-mark-said">{mark.word}</span>
          </span>
        }
        items={items}
      />
    </div>
  );
}
