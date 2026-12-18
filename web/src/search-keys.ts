// SPDX-License-Identifier: MIT
import type { KeyboardEvent } from "react";

export const pageStep = 10;

/** An input method can clear isComposing before the key that confirms the
 * text reaches the field. That key still carries the IME code 229. */
export function isComposing(event: KeyboardEvent) {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

export function isPlainKey(event: KeyboardEvent) {
  return (
    !isComposing(event) &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}
