// SPDX-License-Identifier: MIT
// What a command says on stderr of what it waits for.
import { whileDesignLocked } from "../architecture/design-lock.js";
import type { GraphProgress } from "../graph/commands.js";

export const sayWaiting = (command: string, message: string) =>
  process.stderr.write(`${command}: ${message}\n`);

/** For a command that reads or writes designs: it says once that it waits for
 * another one's write, and `signal` ends that wait. */
export function designWaits(command: string, signal: AbortSignal): void {
  whileDesignLocked({
    signal,
    waiting: () =>
      sayWaiting(
        command,
        "another command is writing this project's design; this one waits for it",
      ),
  });
}

/** The progress of a command's graph work that a person is told: what it
 * waits for. */
export const graphWaits =
  (command: string) =>
  ({ message }: GraphProgress) => {
    if (message) sayWaiting(command, message);
  };
