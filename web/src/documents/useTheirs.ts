// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useState } from "react";
import { ApiError, readUntilAnswered } from "../api";
import type { WrittenDocument } from "./DocumentEditor";

/** What somebody else made of a document while it is written here. */
export interface Theirs {
  revision: string;
  /** What stood there when the writing began. */
  was: string;
  /** What stands there now; none where it was removed. */
  text?: string;
}

/** Reads it once there may be something: `round` counts the changes of the
 * plan since the document was begun, and 0 is none. `onSame` is told when what
 * was read is what the writing began with. */
export function useTheirs(
  { path, from, isNew }: WrittenDocument,
  round: number,
  onSame: () => void,
): { theirs: Theirs | null; error: string } {
  const of = `${from.revision} ${path}`;
  const [read, setRead] = useState<{
    of: string;
    theirs: Theirs | null;
    error: string;
  }>();
  const tellSame = useEffectEvent(onSame);
  useEffect(() => {
    if (!round || isNew) return;
    const request = new AbortController(),
      { signal } = request;
    const textAt = async (revision: string) => {
      try {
        const { text } = (await readUntilAnswered(
          `architecture/document?${new URLSearchParams({ revision, path })}`,
          signal,
        )) as { text: string };
        return text;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return;
        throw error;
      }
    };
    void (async () => {
      const { revision } = (await readUntilAnswered(
        "plan-versions",
        signal,
      )) as { revision: string };
      const [was, text] = await Promise.all([
        from.text ?? textAt(from.revision),
        textAt(revision),
      ]);
      const theirs =
        was === text
          ? null
          : { revision, was: was ?? "", ...(text !== undefined && { text }) };
      if (signal.aborted) return;
      setRead({ of, theirs, error: "" });
      if (!theirs) tellSame();
    })().catch((error: unknown) => {
      if (!signal.aborted)
        setRead({
          of,
          theirs: null,
          error: error instanceof Error ? error.message : String(error),
        });
    });
    return () => request.abort();
  }, [of, path, from.revision, from.text, round, isNew]);
  return read?.of === of ? read : { theirs: null, error: "" };
}
