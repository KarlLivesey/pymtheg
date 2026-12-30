// SPDX-License-Identifier: MIT
// One answer of the server that Home shows a part from.
import { useEffect, useState } from "react";
import { readUntilAnswered } from "../api";
import { nextMoment } from "../moments";

export interface Read<T> {
  /** The last answer; none while the first is awaited, nor once a later read
   * failed: nothing older stands where something is wrong. */
  value: T | null;
  /** The last answer also where a later read failed: for a page that somebody
   * writes on, which says beside it that it is not of now. */
  last: T | null;
  /** Why it could not be read. */
  error: string;
  /** When that read began (moments.ts). */
  began: number;
}

/** Reads `path` (null: not yet), and again with every change of `round`. What
 * was read of the same thing stays until the newer answer is there. */
export function useRead<T>(
  path: string | null,
  round: number | string,
  /** What it is of, where the path has more in it, as the revision. */
  of = path,
): Read<T> {
  const [read, setRead] = useState<Read<T> & { of?: string | null }>(none);
  useEffect(() => {
    if (path === null) return;
    const request = new AbortController(),
      began = nextMoment();
    readUntilAnswered(path, request.signal)
      .then((answer) => {
        if (!request.signal.aborted)
          setRead({
            ...{ value: answer as T, last: answer as T },
            ...{ error: "", of, began },
          });
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        setRead((old) => ({
          value: null,
          last: old.of === of ? old.last : null,
          error: reason instanceof Error ? reason.message : String(reason),
          of,
          began,
        }));
      });
    return () => request.abort();
  }, [path, round, of]);
  return read.of === of ? read : none;
}
const none = { value: null, last: null, error: "", began: 0 };

export interface KeptRead<T> extends Read<T> {
  /** Why it could not be read again: `value` is from before then. */
  notAgain: string;
}
/** With what was read before, where there is nothing newer. */
export function orBefore<T>(
  read: Read<T>,
  before: T | null = null,
): KeptRead<T> {
  const value = read.value ?? read.last ?? before,
    isThere = value !== null;
  return {
    ...read,
    value,
    error: isThere ? "" : read.error,
    notAgain: isThere ? read.error : "",
  };
}
/** The answers of a page that is taken down when one leaves it, the last ones
 * last, and no more than these. */
const kept = new Map<string, unknown>(),
  mostKept = 20;
/** As `useRead`, for a page one comes back to: it does not wait again, but
 * shows what was read last until the newer answer is there. */
export function useKeptRead<T>(
  path: string | null,
  round: number | string,
  of = path,
): KeptRead<T> {
  const read = useRead<T>(path, round, of),
    { value } = read;
  useEffect(() => {
    if (of === null || value === null) return;
    kept.delete(of);
    kept.set(of, value);
    if (kept.size > mostKept) kept.delete(kept.keys().next().value!);
  }, [of, value]);
  return orBefore(read, of === null ? null : ((kept.get(of) as T) ?? null));
}
