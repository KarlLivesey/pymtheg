// SPDX-License-Identifier: MIT
/** The CLI's signals, listened for from its entry (main.ts) on, before it
 * starts anything: while the command runs, a signal stops it (`cancel`).
 * C-50 review (Sol): once the command has finished, one signal must not cut
 * its output short, and the user can always get out. The handlers stay
 * until stdout and stderr have drained (main-commands.ts): a first signal
 * in that time is noted and the drain goes on; a second ends the CLI at
 * once with exit code 130 (the output may then be cut short). */
export const cancel = new AbortController();
// C-54: a closed terminal (SIGHUP) ends the command the same orderly way, so
// the exit hooks kill the toolchain processes it started; by default Node
// would die at once and kill nothing (the children are in their own groups).
// SIGQUIT would also end Node at once, killing nothing it started.
const stopping = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;
let finished = false;
// Every signal, the stop taken while the command ran included: the second
// ends the drain (while the command runs, a second does nothing more).
let signals = 0;
const onSignal = (): void => {
  signals++;
  if (!finished) return cancel.abort();
  if (signals >= 2) process.exit(130);
};

export function listenForSignals(): void {
  for (const signal of stopping) process.on(signal, onSignal);
}

/** The command has finished: from now on a second signal ends the CLI at
 * once, as one that came already does. */
export function commandFinished(): void {
  finished = true;
  if (signals >= 2) process.exit(130);
}

export function stopListening(): void {
  for (const signal of stopping) process.removeListener(signal, onSignal);
}
