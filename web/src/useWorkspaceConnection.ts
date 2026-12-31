// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ProjectView, StudioEvent } from "../../src/studio/protocol";
import { api, ApiError, events, project } from "./api";
import { onNewSession } from "./session";
import type { Away } from "./StudioAway";

const newAddress =
  "Studio is open under a new address. This tab still holds what was not saved in it. Open the new address in another tab, or start here again without it.";

/** Not said: each page says itself that it is being read. */
const opening = "opening";

/** Restore the editor only once. On reconnect, subscribe before reading the
 * snapshot so events during the read follow it in stream order. */
export function useWorkspaceConnection(
  open: (data: ProjectView) => void,
  refresh: (data: ProjectView) => void,
  receive: (event: StudioEvent) => void,
) {
  const opened = useRef(false);
  const [isShut, setShut] = useState(true);
  const delay = useRef(1000);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState<string>(opening);
  /** What the browser or Studio said to the last try. */
  const [detail, setDetail] = useState("");
  /** Why it could not open the project, where it answered at all. */
  const [refusal, setRefusal] = useState("");
  const [canRetry, setCanRetry] = useState(false);
  const [isStartedAgain, setStartedAgain] = useState(false);
  const [enter, setEnter] = useState<(() => void) | null>(null);
  useEffect(() => onNewSession((enter) => setEnter(() => enter)), []);
  const restore = useEffectEvent(open);
  const update = useEffectEvent(refresh);
  const deliver = useEffectEvent(receive);

  function retry() {
    setMessage("Asking Studio again…");
    setAttempt((n) => n + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    async function snapshot() {
      const data = project(await api("project", undefined, signal));
      signal.throwIfAborted();
      if (opened.current) update(data);
      else {
        restore(data);
        opened.current = true;
        setShut(false);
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
        setStartedAgain(true);
        setMessage(
          "Studio was started again. Copy what you have not sent from this tab, then open the address that Studio printed.",
        );
        return;
      }
      // Whatever has a status is an answer. Why there is none is not known
      // here, nor whether it will come.
      const why = error instanceof ApiError ? error.message : "";
      setRefusal(why);
      const kept =
        "What was not sent is only in this tab: keep it open. It tries again by itself.";
      setMessage(
        why
          ? `Studio answers, but could not open the project: ${why}${opened.current ? ` ${kept}` : ""}`
          : opened.current
            ? `Studio does not answer. ${kept}`
            : "Studio does not answer yet. This page tries again by itself.",
      );
      setDetail(why ? "" : String(error));
      setCanRetry(true);
      timer = window.setTimeout(retry, delay.current);
      delay.current = Math.min(delay.current * 2, 30000);
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [attempt]);
  /** Null while it answers, or was not reached for the first time yet. */
  const away: Away | null =
    isStartedAgain || enter
      ? { is: "started again", enter }
      : canRetry
        ? refusal
          ? { is: "refusing", why: refusal, isShut, askAgain: retry }
          : { is: "silent", askAgain: retry }
        : null;
  return {
    away,
    connected: !message && !enter,
    // Whatever becomes of this tab's own connection meanwhile. Where nothing
    // was read yet the page says it itself.
    message: enter
      ? newAddress
      : message === opening || (away?.is === "refusing" && isShut)
        ? ""
        : message,
    detail: canRetry && !enter ? detail : "",
    retry: canRetry && !enter ? retry : null,
    enter,
  };
}
