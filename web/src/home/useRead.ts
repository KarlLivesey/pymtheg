// SPDX-License-Identifier: MIT
// One answer of the server that Home shows a part from.
import { useEffect, useState } from "react";
import { api } from "../api";

export interface Read<T> {
  /** The last answer; none while the first is awaited, nor once a later read
   * failed: nothing older stands where something is wrong. */
  value: T | null;
  /** Why it could not be read. */
  error: string;
}

/** Reads `path` (null: not yet), and again with every change of `round`. */
export function useRead<T>(path: string | null, round: number): Read<T> {
  const [read, setRead] = useState<Read<T> & { path?: string }>({
    value: null,
    error: "",
  });
  useEffect(() => {
    if (path === null) return;
    const request = new AbortController();
    api(path, undefined, request.signal)
      .then((answer) => {
        if (!request.signal.aborted)
          setRead({ value: answer as T, error: "", path });
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        setRead({
          value: null,
          error: reason instanceof Error ? reason.message : String(reason),
          path,
        });
      });
    return () => request.abort();
  }, [path, round]);
  return read.path === path ? read : { value: null, error: "" };
}
