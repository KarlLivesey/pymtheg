// SPDX-License-Identifier: MIT
// Shows in the editor what the latest check found (fault-marks.ts), and opens
// one message: the first error's after a check someone asked for, or that of
// the finding they go to. A check that ran by itself opens and closes none, as
// the lines below it would move while one types.
import {
  useEffect,
  useEffectEvent,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type { EditorView } from "@codemirror/view";
import { titlesOf } from "../../src/reporting/finding-list";
import type { Report } from "../../src/reporting/report";
import type { Finding } from "../../src/shared/finding";
import {
  hideMessage,
  isError,
  keepOrMend,
  showFaults,
  showMessage,
  steadyLine,
  type OpenMessage,
  type OpenMessages,
} from "./fault-marks";

/** The findings of the text shown, by their place in it. */
export interface Found {
  findings: readonly Finding[];
  report: Report;
  /** The check, if someone asked for it: it did not run by itself. */
  asked: string | undefined;
}

export function useFaults(
  view: RefObject<EditorView | null>,
  messages: OpenMessages,
  /** Undefined while no check is of this text: what is shown stays. */
  found: Found | undefined,
  /** Where the editor has an offset of the source. */
  position: (offset: number) => number,
  /** The finding that is gone to; another object for each time. */
  goTo: { finding: Finding } | null,
  content: (message: OpenMessage, close: () => void) => ReactNode,
) {
  // Typing a letter and taking it back shows the same check a second time.
  const answered = useRef<string>(undefined);
  const place = (
    finding: Finding,
    report: Report,
    titleOf = titlesOf(report),
  ) => ({
    finding,
    report,
    title: titleOf(finding),
    from: position(finding.span.start),
    to: position(finding.span.end),
  });
  const show = useEffectEvent(
    (editor: EditorView, { findings, report, asked }: Found) => {
      const titleOf = titlesOf(report),
        faults = findings.map((finding) => place(finding, report, titleOf));
      const isAsked = !!asked && asked !== answered.current;
      // Who types stays at the line where they are, whatever comes above it.
      const isSteady = isAsked ? undefined : steadyLine(editor);
      showFaults(editor, faults);
      if (isAsked) {
        answered.current = asked;
        const first = faults.find(isError);
        if (first) showMessage(editor, messages, first);
        else if (messages.get()) hideMessage(editor, messages);
      } else keepOrMend(editor, messages, faults);
      isSteady?.();
    },
  );
  const go = useEffectEvent((editor: EditorView, finding: Finding) => {
    if (found) showMessage(editor, messages, place(finding, found.report));
  });
  useEffect(() => {
    if (view.current && found) show(view.current, found);
  }, [view, found]);
  useEffect(() => {
    if (view.current && goTo) go(view.current, goTo.finding);
  }, [view, goTo]);
  const open = useSyncExternalStore(messages.subscribe, messages.get);
  return (
    open &&
    createPortal(
      content(open, () => {
        if (!view.current) return;
        hideMessage(view.current, messages);
        view.current.focus();
      }),
      open.host,
    )
  );
}
