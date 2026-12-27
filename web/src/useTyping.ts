// SPDX-License-Identifier: MIT
// Whether one types in a text with little room (designs-layout.ts). The
// stylesheet reads it from the page, with the height that is seen.
import { useEffect, useState } from "react";
import { isTyping } from "../../src/studio/designs-layout";

/** The text, and what stands by the thumb while one types. */
const text = ".text-editor-container, .source-line";

export function useTyping(isReadOnly: boolean) {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const page = document.documentElement,
      seen = window.visualViewport;
    const look = () => {
      // Zoomed in, less is seen of the same height.
      const height = Math.round(
        seen ? seen.height * seen.scale : window.innerHeight,
      );
      const now = isTyping({
        width: window.innerWidth,
        height,
        hasTextFocus: !isReadOnly && !!document.activeElement?.closest(text),
      });
      page.toggleAttribute("data-typing", now);
      if (now) page.style.setProperty("--seen", `${height}px`);
      else page.style.removeProperty("--seen");
      setTyping(now);
    };
    // From one element to the next nothing has the focus for a moment.
    const left = () => queueMicrotask(look);
    look();
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", left);
    window.addEventListener("resize", look);
    seen?.addEventListener("resize", look);
    return () => {
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", left);
      window.removeEventListener("resize", look);
      seen?.removeEventListener("resize", look);
      page.removeAttribute("data-typing");
      page.style.removeProperty("--seen");
    };
  }, [isReadOnly]);
  return typing;
}
