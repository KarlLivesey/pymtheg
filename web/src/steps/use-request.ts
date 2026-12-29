// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";
import type { BlockDocument } from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import type { FocusTarget } from "../BlockEditorFocus";

/** An edit that the server makes is wanted as long as what asked for it stands
 * there: whatever takes that away, a Cancel, Escape or another line, ends the
 * request with it. While one is under way another press does nothing. */
export function useRequest({ structure }: BlockCards) {
  const underWay = useRef<AbortController | null>(null);
  useEffect(() => () => underWay.current?.abort(), []);
  return async (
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
}
