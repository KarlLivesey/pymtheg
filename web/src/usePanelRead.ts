// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { readUntilAnswered } from "./api";

type Refresh = number | string | object;

/** Pages of one record can share a key to keep the last answer visible
 * while paging. Only the exact request supplies current data or errors. */
export function usePanelRead<T>(
  path: string,
  refresh: Refresh,
  revision = "",
  keepFor = path,
) {
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{
    path: string;
    keepFor: string;
    revision: string;
    refresh: Refresh;
    attempt: number;
    data?: T;
    error?: string;
    /** What was read before a read that failed. */
    before?: T | undefined;
  }>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    const request = { path, keepFor, revision, refresh, attempt };
    readUntilAnswered(path, abort.signal)
      .then((answer) => {
        if (!abort.signal.aborted) setRead({ ...request, data: answer as T });
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted)
          setRead((was) => ({
            ...request,
            error: String(e),
            before:
              was?.keepFor === keepFor && was.revision === revision
                ? (was.data ?? was.before)
                : undefined,
          }));
      });
    return () => abort.abort();
  }, [path, keepFor, revision, refresh, attempt]);
  const previous = read?.path === path ? read : null;
  const last =
    read?.keepFor === keepFor && read.revision === revision ? read : null;
  const current =
    last?.path === path && last.refresh === refresh && last.attempt === attempt
      ? last
      : null;
  return {
    // Lists that span revisions can keep their place during a plan refresh.
    previous: previous?.data,
    // Stays while it is read again, and when that fails.
    last: last?.data ?? last?.before,
    data: current?.data,
    error: current?.error ?? "",
    retry: () => setAttempt((n) => n + 1),
  };
}
