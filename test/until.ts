// SPDX-License-Identifier: MIT
// Waiting for a condition that has no event to wait on: a file another
// process writes (an fs.watch event can be missed under load), or the end of
// a process that is not this test's child. It polls, with no deadline: a
// condition that never holds is a hang for the test runner to report.
// This is the only place a test sleeps.
import { setTimeout as pause } from "node:timers/promises";

const POLL_MS = 10;

/** Resolves true once `condition()` holds, or false once `signal` aborts. */
export async function until(
  condition: () => unknown,
  signal?: AbortSignal,
): Promise<boolean> {
  while (!(await condition())) {
    if (signal?.aborted) return false;
    await pause(POLL_MS);
  }
  return true;
}
