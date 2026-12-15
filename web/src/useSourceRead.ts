// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";

/** Only the latest open or reload may change the editor selection. */
export function useSourceRead() {
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<{
    message: string;
    cancel: () => void;
  } | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);

  function cancel() {
    active.current?.abort();
  }

  function start(message: string, parent?: AbortSignal) {
    cancel();
    const controller = new AbortController();
    active.current = controller;
    const signal = parent
      ? AbortSignal.any([parent, controller.signal])
      : controller.signal;
    // Avoid moving the editor for fast reads. The scenario dialog supplies
    // its own progress and cancellation when it passes a signal.
    const timer = parent
      ? undefined
      : window.setTimeout(() => {
          setProgress({ message, cancel: () => controller.abort() });
        }, 200);
    function finish() {
      window.clearTimeout(timer);
      if (active.current !== controller) return;
      active.current = null;
      setProgress(null);
    }
    signal.addEventListener("abort", finish, { once: true });
    return { signal, finish };
  }
  return { start, cancel, progress };
}
