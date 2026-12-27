// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { api } from "./api";
import { lastPlanSaid, onLastPlan } from "./last-plan-said";

/** How often it is asked whether the design files are mended: who mends them
 * and looks at the page makes no read of their own. */
const askAgainMs = 3000;

/** Whether the plan shown is an older one, and why. */
export function useLastPlan(
  /** Another number when the files changed: asked at once. */
  changes: number,
  /** The files can be read again: what is shown is still the older plan. */
  onMended: () => void,
) {
  const { refused, asks, shown } = useSyncExternalStore(
    onLastPlan,
    lastPlanSaid,
  );
  const mended = useEffectEvent(onMended);
  // The answer says it, as every answer does.
  useEffect(() => {
    const request = new AbortController();
    api("last-plan", undefined, request.signal).catch(() => {});
    return () => request.abort();
  }, [changes]);
  const isRefused = refused !== null;
  useEffect(() => {
    if (!isRefused) return;
    let timer = 0;
    const ask = () => {
      timer = window.setTimeout(() => {
        void (document.hidden ? Promise.resolve() : api("last-plan"))
          .catch(() => {})
          .finally(() => {
            if (timer) ask();
          });
      }, askAgainMs);
    };
    ask();
    return () => {
      window.clearTimeout(timer);
      timer = 0;
      mended();
    };
  }, [isRefused]);
  return { refused, asks, noPlan: isRefused && !shown };
}
