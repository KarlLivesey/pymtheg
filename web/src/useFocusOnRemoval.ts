// SPDX-License-Identifier: MIT
import { useCallback, type RefObject } from "react";

/** A refresh can remove controls without a click. Move focus before they
 * disappear, but only if the user is still on one of them. */
export function useFocusOnRemoval(
  targetRef: RefObject<HTMLElement | null> | undefined,
  containerRef?: RefObject<HTMLElement | null>,
) {
  return useCallback(
    (node: HTMLElement | null) => {
      if (containerRef) containerRef.current = node;
      if (!node) return;
      return () => {
        if (targetRef && node.contains(document.activeElement))
          targetRef.current?.focus({ preventScroll: true });
        if (containerRef) containerRef.current = null;
      };
    },
    [targetRef, containerRef],
  );
}
