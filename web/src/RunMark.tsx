// SPDX-License-Identifier: MIT
// The run, small at the top right: one mark with the file and how it stands,
// and a menu of what can be done with it. In Designs it shows only a run
// other than the one on the screen; the toolbar there tells of its own. On a
// phone the bar of places has its sign, on Designs, and there the rest is.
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
  /** What more a behaviour run was asked. */
  checks: Pick<StudioRun["request"], "cover" | "deadlockFree"> | undefined;
  file: string;
  reason: string;
}

/** What is said of a run, and what one can do with it. */
export interface RunSaid {
  /** All of it in words, for assistive technology and the tooltip. */
  whole: string;
  file: string;
  mark: ShownState;
  items: MenuAction[];
}

/** The run to tell of, where there is one. Another `place` begins anew: what was
 * seen in Designs is not told again outside. */
export function useRunSaid({
  place,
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
  place: string;
  notStarted: NotStarted | null;
  onSeen: () => void;
  onDesigns: () => void;
  active: StudioRun | undefined;
  runs: StudioRun[];
  root: string | undefined;
  editor:
    | {
        selectedId: string | undefined;
        /** The run at work is not the one the editor shows. */
        other: boolean;
      }
    | undefined;
  cancellation: ReturnType<typeof useRunCancellation>;
  onOpen: (run: StudioRun, tab: "findings" | "compare") => void;
}): RunSaid | undefined {
  const [{ at, seen }, setLast] = useState({ at: place, seen: active?.id });
  const setSeen = (id: string | undefined) => setLast({ at: place, seen: id });
  if (at !== place || (active && active.id !== seen)) setSeen(active?.id);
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
    return {
      whole: `${kinds[notStarted.kind]} of ${notStarted.file} could not start. ${notStarted.reason}`,
      file: basename(notStarted.file),
      mark: { mark: "unchecked", word: "not started", tone: "look" },
      items: [
        { label: "Go to the design", onSelect: onDesigns },
        { label: "Do not show it here", onSelect: onSeen },
      ],
    };
  if (!run || run.status === "superseded") return;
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
          label: cancellation.pending ? "Stopping…" : "Stop it",
          disabled: cancellation.pending,
          onSelect: cancellation.cancel,
        },
      ]
    : [
        {
          label: "See what was found",
          onSelect: () => onOpen(run, "findings"),
        },
        ...(run.report
          ? [
              {
                label: "Compare it with another",
                onSelect: () => onOpen(run, "compare"),
              },
            ]
          : []),
        { label: "Do not show it here", onSelect: () => setSeen(undefined) },
      ];
  const whole = `${kinds[run.request.kind]} of ${run.request.file}: ${active ? said : (outcome ?? run.status)}${open && beside ? `, ${open} open here and ${beside} in other files` : ""}`;
  return { whole, file, mark, items };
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
export const RunSign = ({ tone }: { tone: ShownState["tone"] }) => (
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

export function RunMark({
  said: { whole, file, mark, items },
  content,
}: {
  said: RunSaid;
  /** Where the focus goes when it is gone. */
  content: RefObject<HTMLElement | null> | undefined;
}) {
  const box = useFocusOnRemoval(content);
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
