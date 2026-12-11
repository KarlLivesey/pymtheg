// SPDX-License-Identifier: MIT
import { readFile } from "node:fs/promises";

/**
 * Resolves once `pid` is in one of `states` (or gone, with `allowGone`):
 * observes the kernel state rather than guessing how fast a signal is
 * delivered. There is no deadline; a state that never comes is a hang.
 */
export async function processState(
  pid: number,
  states: readonly string[],
  allowGone = false,
): Promise<void> {
  for (;;) {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(")") + 2)[0];
      if (state !== undefined && states.includes(state)) return;
    } catch (error) {
      if (
        allowGone &&
        ["ENOENT", "ESRCH"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        return;
      throw error;
    }
  }
}
