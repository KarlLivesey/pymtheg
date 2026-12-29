// SPDX-License-Identifier: MIT
// What the forms in Steps share that ask the server for an edit.
import { useEffect, useRef, useState } from "react";
import type { BlockDocument } from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import type { FocusTarget } from "../BlockEditorFocus";

/** Only who says no ends an edit, by Cancel or Escape in its own form (`stop`).
 * Who goes on to another line has asked for it all the same. While one is
 * under way another press does nothing. */
export function useRequest({ structure }: BlockCards) {
  const underWay = useRef<AbortController | null>(null);
  const request = async (
    make: (doc: BlockDocument, signal: AbortSignal) => Promise<string | null>,
    target?: FocusTarget,
    format?: boolean,
  ): Promise<true | undefined> => {
    if (underWay.current) return undefined;
    const { signal } = (underWay.current = new AbortController());
    try {
      return await structure(
        (doc) => make(doc, signal),
        target,
        format,
        signal,
      );
    } finally {
      underWay.current = null;
    }
  };
  return { request, stop: () => underWay.current?.abort() };
}

/** Why an edit cannot be made: said where it was asked for, or above the steps
 * where that is there no more. */
export function useRefusal({ setError }: BlockCards) {
  const [refused, setRefused] = useState("");
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  const refuse = (why: string) => (isHere.current ? setRefused : setError)(why);
  return { refused, refuse, forget: () => setRefused("") };
}
