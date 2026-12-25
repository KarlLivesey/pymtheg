// SPDX-License-Identifier: MIT
/**
 * The Rust run with every feature on, made by the process that watches the
 * project once its first answers stand and nothing was edited for a while.
 * It is a `pymtheg graph index` of its own (cli/rust-second-run.ts), which
 * decides whether it may start. An edit or an explicit index ends it
 * before anything else writes the graph; so does closing the project.
 */
import {
  closeRustUpgrade,
  createRustUpgrade,
  launchIndex,
  stopRustUpgrade,
  upgradeAfter,
  type RustUpgrade,
} from "./rust-upgrade.js";

/** Set for the `graph index` that makes the second run only. */
export const RUST_SECOND_RUN = "PYMTHEG_RUST_SECOND_RUN";

/** After an edit it starts again from the beginning, for as much processor
 * time as a first index: not at every pause. */
const quietMs = () =>
  Number(process.env.PYMTHEG_RUST_SECOND_RUN_QUIET_MS ?? 10 * 60_000);

export interface RustSecondRun {
  readonly run: RustUpgrade;
  readonly quietMs: number;
  /** A sync, an explicit index or the default run is at work: its answers
   * come first. */
  readonly busy: () => boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export const createRustSecondRun = (
  root: string,
  busy: () => boolean,
  options: {
    launch?: RustUpgrade["launch"] | undefined;
    quietMs?: number | undefined;
  } = {},
): RustSecondRun => ({
  run: createRustUpgrade(
    root,
    options.launch ?? ((at) => launchIndex(at, RUST_SECOND_RUN)),
  ),
  quietMs: options.quietMs ?? quietMs(),
  busy,
  timer: undefined,
});

function wait(second: RustSecondRun): void {
  second.timer = setTimeout(() => {
    // On a large project that can take longer than the quiet time.
    if (second.busy()) wait(second);
    else upgradeAfter(second.run, "stale", true);
  }, second.quietMs);
  second.timer.unref();
}

/** Something was edited, or is to be indexed: ends a run and waits anew.
 * Settles once the run has gone. */
export async function yieldSecondRun(second: RustSecondRun): Promise<void> {
  clearTimeout(second.timer);
  if (second.run.closed) return;
  wait(second);
  await stopRustUpgrade(second.run);
}

export async function closeSecondRun(second: RustSecondRun): Promise<void> {
  clearTimeout(second.timer);
  await closeRustUpgrade(second.run);
}
