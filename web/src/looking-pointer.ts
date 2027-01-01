// SPDX-License-Identifier: MIT
// Whether somebody looks at a place of the text with the mouse. A finger only
// touches, and under a mouse that rests the text can move on by itself, as F8
// does: neither asks what stands there.
import { EditorView } from "@codemirror/view";

export function lookingPointer() {
  let isLooking = false,
    at = "";
  return {
    isLooking: () => isLooking,
    handlers: EditorView.domEventHandlers({
      pointermove: ({ pointerType, clientX, clientY }) => {
        const now = `${clientX} ${clientY}`;
        // The browser says so too when only the page has moved.
        if (now !== at) isLooking = pointerType === "mouse";
        at = now;
      },
      pointerdown: () => {
        isLooking = false;
      },
      keydown: () => {
        isLooking = false;
      },
    }),
  };
}
