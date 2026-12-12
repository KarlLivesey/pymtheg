// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { api } from "./api";

type Refresh = number | string | object;

/** Keep the last answer for the same path and revision during a refresh. A retry
 * reissues only the failed request, without changing the selection. */
export function usePanelRead<T>(path: string, refresh: Refresh, revision = "") {
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{
    path: string;
    revision: string;
    refresh: Refresh;
    attempt: number;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    const request = { path, revision, refresh, attempt };
    api(path, undefined, abort.signal)
      .then((answer) => {
        if (!abort.signal.aborted) setRead({ ...request, data: answer as T });
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted) setRead({ ...request, error: String(e) });
      });
    return () => abort.abort();
  }, [path, revision, refresh, attempt]);
  const previous = read?.path === path ? read : null;
  const last = previous?.revision === revision ? previous : null;
  const current =
    last?.refresh === refresh && last.attempt === attempt ? last : null;
  return {
    // Lists that span revisions can keep their place during a plan refresh.
    previous: previous?.data,
    last: last?.data,
    data: current?.data,
    error: current?.error ?? "",
    retry: () => setAttempt((n) => n + 1),
  };
}
