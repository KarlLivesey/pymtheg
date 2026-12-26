// SPDX-License-Identifier: MIT
// What waits for a person's choice, once the plan shown is an older one.
import { useState } from "react";
import type { DesignWaiting } from "../../../src/shared/design-questions";
import { useRead } from "../home/useRead";

export function useDesignWaiting(
  /** Why the design files cannot be read; null when they can. */
  refused: string | null,
  /** Another number whenever the plan or its files changed. */
  changes: number,
) {
  const [again, setAgain] = useState(0);
  const { value } = useRead<DesignWaiting>(
    refused === null ? null : "design-waiting",
    changes + again,
  );
  return value?.questions.length
    ? { ...value, readAgain: () => setAgain((n) => n + 1) }
    : null;
}
