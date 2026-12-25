// SPDX-License-Identifier: MIT
// The run, small at the top right: one mark with the file and how it stands,
// and a menu of what can be done with it. In Designs it shows only a run
// other than the one on the screen; the toolbar there tells of its own.
import { type RefObject, useMemo, useState } from "react";
import { reportStatus } from "../../src/reporting/status";
import type { StudioRun } from "../../src/studio/protocol";
import type { useRunCancellation } from "./WorkspaceToolbar";
import { basename, reportCounts, runProgress } from "./app-helpers";
import { Menu, type MenuAction } from "./ui/Menu";
import { StateMark } from "./ui/StateMark";
import type { ShownState } from "./ui/state";
import { useFocusOnRemoval } from "./useFocusOnRemoval";

const kinds = {
  check: "Check",
  simulate: "Simulation",
  verify: "Verification",
};

// Remembers just the ID of the run seen in progress in this view, without
// keeping a report alive after it leaves History.
export function RunMark({
  active,
  runs,
  editor,
  cancellation,
  onOpen,
}: {
  active: StudioRun | undefined;
  runs: StudioRun[];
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
  const open = useMemo(() => {
    const { findings, pending } = reportCounts(report);
    return findings + pending;
  }, [report]);
  if (!run || run.status === "superseded") return null;
  const file = basename(run.request.file);
  const said = active
    ? runProgress(active)
    : report
      ? open
        ? `${open} open`
        : "nothing open"
      : run.status;
  const mark: ShownState = active
    ? { mark: "planned", word: said, tone: "" }
    : report && !open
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
  const whole = `${kinds[run.request.kind]} of ${run.request.file}: ${active ? said : (outcome ?? run.status)}`;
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
          <StateMark state={mark}>
            <span className="run-mark-text">
              {file}: {said}
            </span>
          </StateMark>
        }
        items={items}
      />
    </div>
  );
}
