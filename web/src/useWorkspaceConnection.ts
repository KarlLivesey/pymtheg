// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ProjectView, StudioEvent } from "../../src/studio/protocol";
import { ApiError, apiJson, events, project } from "./api";
import { onNewSession } from "./session";

const newAddress =
  "Studio is open under a new address. This tab still holds what was not saved in it. Open the new address in another tab, or start here again without it.";

/** Restore the editor only once. On reconnect, subscribe before reading the
 * snapshot so events during the read follow it in stream order. */
export function useWorkspaceConnection(
  open: (data: ProjectView) => void,
  refresh: (data: ProjectView) => void,
  receive: (event: StudioEvent) => void,
) {
  const opened = useRef(false);
  const delay = useRef(1000);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState("Opening workspace…");
  const [canRetry, setCanRetry] = useState(false);
  const [enter, setEnter] = useState<(() => void) | null>(null);
  useEffect(() => onNewSession((enter) => setEnter(() => enter)), []);
  const restore = useEffectEvent(open);
  const update = useEffectEvent(refresh);
  const deliver = useEffectEvent(receive);

  function retry() {
    setMessage("Reconnecting to the workspace…");
    setAttempt((n) => n + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    async function snapshot() {
      // Once: whether it is answered is what is asked here.
      const data = project(await apiJson("project", undefined, signal));
      signal.throwIfAborted();
      if (opened.current) update(data);
      else {
        restore(data);
        opened.current = true;
      }
    }
    // Fetch in parallel on first open. A retry must cover the gap since
    // the previous subscription, including runs finished in another tab.
    const initial = attempt === 0 ? snapshot() : null;
    const stream = events(deliver, signal, async () => {
      await (initial ?? snapshot());
      signal.throwIfAborted();
      delay.current = 1000;
      setMessage("");
      setCanRetry(false);
    });
    void Promise.all([initial, stream]).catch((error: unknown) => {
      if (signal.aborted) return;
      controller.abort();
      if (error instanceof ApiError && error.status === 401) {
        setCanRetry(false);
        setMessage(
          "This Studio session has ended. Keep this tab open for your edits and open the new Studio address in another tab.",
        );
        return;
      }
      const seconds = delay.current / 1000;
      const reason = opened.current
        ? "Workspace connection lost. Your edits are still here."
        : "Could not open the workspace.";
      setMessage(`${reason} Retrying in ${seconds} s. ${String(error)}`);
      setCanRetry(true);
      timer = window.setTimeout(retry, delay.current);
      delay.current = Math.min(delay.current * 2, 30000);
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [attempt]);
  return {
    connected: !message && !enter,
    // Whatever becomes of this tab's own connection meanwhile.
    message: enter ? newAddress : message,
    retry: canRetry && !enter ? retry : null,
    enter,
  };
}
