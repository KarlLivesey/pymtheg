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
import type { Report } from "../../src/reporting/report";
import type { Finding } from "../../src/shared/identity";
import {
  hideMessage,
  isError,
  showFaults,
  showMessage,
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
  const place = (finding: Finding, report: Report) => ({
    finding,
    report,
    from: position(finding.span.start),
    to: position(finding.span.end),
  });
  const show = useEffectEvent(
    (editor: EditorView, { findings, report, asked }: Found) => {
      const faults = findings.map((finding) => place(finding, report));
      showFaults(editor, faults);
      const open = messages.get();
      if (asked && asked !== answered.current) {
        answered.current = asked;
        const first = faults.find(isError);
        if (first) showMessage(editor, messages, first);
        else if (open) hideMessage(editor, messages);
      } else if (open) {
        const again = findings.find(
          ({ code, message }) =>
            code === open.finding.code && message === open.finding.message,
        );
        messages.set(
          again
            ? { ...open, finding: again, report, isMended: false }
            : { ...open, isMended: true },
        );
      }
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
