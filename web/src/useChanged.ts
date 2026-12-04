// SPDX-License-Identifier: MIT
import { useState } from "react";

/**
 * Reports, during render, that any of the inputs differs from the previous
 * render, so the caller can reset dependent state before the result is shown
 * (https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes).
 * Inputs compare by identity.
 */
export function useChanged(inputs: readonly unknown[]): boolean {
  const [shown, setShown] = useState(inputs);
  const changed =
    inputs.length !== shown.length ||
    inputs.some((value, i) => !Object.is(value, shown[i]));
  if (changed) setShown(inputs);
  return changed;
}
