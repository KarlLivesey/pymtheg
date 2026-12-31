// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { LeftOut } from "../../src/shared/left-out";
import type { ProjectView } from "../../src/studio/protocol";
import { api } from "./api";

const writesIn = "textarea, input, [contenteditable=true]";

/** What Git leaves out of the design, asked again wherever it could be said of
 * something new: at another place, after a change of the plan, when somebody
 * begins to write, and when they come back to the window, where they may have
 * changed the rules. */
export function useLeftOut(
  project: ProjectView | null,
  /** Another one: another place, or the plan has changed. */
  round: string,
): LeftOut | undefined {
  const root = project?.root,
    [answer, setAnswer] = useState<{ of: string; leftOut?: LeftOut }>(),
    last = useRef<AbortController>(undefined);
  const ask = useEffectEvent(() => {
    if (!root) return;
    last.current?.abort();
    const request = (last.current = new AbortController());
    api("left-out", undefined, request.signal)
      .then((told) => {
        if (request.signal.aborted) return;
        const { leftOut } = told as { leftOut: LeftOut | null };
        setAnswer({ of: root, ...(leftOut && { leftOut }) });
      })
      // What was known stays; the next time it is asked again.
      .catch(() => {});
  });
  useEffect(() => ask(), [root, round]);
  useEffect(() => {
    const begins = ({ target }: FocusEvent) => {
      if (target instanceof Element && target.matches(writesIn)) ask();
    };
    const back = () => ask();
    document.addEventListener("focusin", begins);
    window.addEventListener("focus", back);
    return () => {
      last.current?.abort();
      document.removeEventListener("focusin", begins);
      window.removeEventListener("focus", back);
    };
  }, []);
  return answer && answer.of === root ? answer.leftOut : project?.leftOut;
}
