// SPDX-License-Identifier: MIT
/**
 * The Rust run with every feature on, and those of packages below the root,
 * made by the process that watches the project once its first answers stand
 * and nothing was edited for a while.
 * It is a `pymtheg graph index` of its own (cli/rust-second-run.ts), started
 * only where it is wanted and has the memory. It has the turn to index only
 * while it publishes, so nobody waits for its tools. An edit, or an explicit
 * index that has something to do, ends it, as its answers would be of old
 * files and the default run waits for it; so does closing the project.
 */
import {
  memoryLeftFree,
  nestedRunView,
  publishedRust,
  secondRunEnded,
  secondRunTries,
  secondRunView,
} from "../graph/rust-second-run.js";
import { usableMemory } from "../graph/usable-memory.js";
import { loadConfig } from "../project/config.js";
import { readLocalTrust } from "../project/local-trust.js";
import { graphToolchains } from "../shared/config.js";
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

/** How long a run has to go before it is killed: the default run after an edit
 * waits for that, and an index only if it was publishing. */
const goneInMs = 5_000;

/** Whether to start it: `later` while only memory is short, `mend` where one
 * was killed while it wrote and the graph is not complete since. */
type Verdict = "start" | "later" | "mend" | "no";

export interface RustSecondRun {
  readonly run: RustUpgrade;
  readonly quietMs: number;
  readonly graceMs: number;
  /** A sync, an explicit index or the default run is at work: its answers
   * come first. */
  readonly busy: () => boolean;
  readonly wanted: () => Promise<Verdict>;
  /** Has the project indexed, which makes the graph complete again. */
  readonly mend: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Moves with each edit and at the close: what was asked before is void. */
  turn: number;
}

const RUNS = [
  ["features", secondRunView],
  ["nested", nestedRunView],
] as const;

/** Asked before anything is started: settings, trust, what waits, memory. */
async function wantedIn(root: string): Promise<Verdict> {
  try {
    const { config } = await loadConfig(root);
    const setting = config.graph?.rustAllFeatures;
    if (setting !== undefined) return "no";
    if (!graphToolchains(config, await readLocalTrust(root)).rust) return "no";
    const rust = publishedRust(root);
    if (!rust)
      return RUNS.some(([run]) => secondRunTries(root, run)?.begun)
        ? "mend"
        : "no";
    const views = RUNS.map(([run, view]) =>
      view(rust, {
        setting,
        ended: secondRunEnded(root, run, rust.key),
        running: false,
        usableBytes: usableMemory,
        leftFree: memoryLeftFree(),
      }),
    );
    return views.some((view) => view?.ready)
      ? "start"
      : views.some((view) => view?.short)
        ? "later"
        : "no";
  } catch {
    // Settings that cannot be read.
    return "no";
  }
}

export const createRustSecondRun = (
  root: string,
  busy: () => boolean,
  mend: () => void,
  options: {
    launch?: RustUpgrade["launch"];
    quietMs?: number;
    graceMs?: number;
    wanted?: () => Promise<Verdict>;
  } = {},
): RustSecondRun => ({
  run: createRustUpgrade(
    root,
    options.launch ?? ((at) => launchIndex(at, RUST_SECOND_RUN)),
  ),
  quietMs: options.quietMs ?? quietMs(),
  graceMs: options.graceMs ?? goneInMs,
  busy,
  wanted: options.wanted ?? (() => wantedIn(root)),
  mend,
  timer: undefined,
  turn: 0,
});

function wait(second: RustSecondRun): void {
  clearTimeout(second.timer);
  second.timer = setTimeout(() => void look(second), second.quietMs);
  second.timer.unref();
}

async function look(second: RustSecondRun): Promise<void> {
  // On a large project that can take longer than the quiet time.
  if (second.busy() || second.run.child) return wait(second);
  const { turn } = second;
  let verdict = await second.wanted();
  if (turn !== second.turn) return;
  if (verdict === "start" && !second.busy()) {
    upgradeAfter(second.run, "stale", true);
    await second.run.exited;
    if (turn !== second.turn) return;
    verdict = await second.wanted();
    if (turn !== second.turn) return;
  }
  if (verdict === "mend" && !second.busy()) second.mend();
  // How often it is tried is kept beside the graph (graph/rust-second-run.ts).
  if (verdict !== "no") wait(second);
}

/** Something was edited, or is to be indexed: ends a run and waits anew.
 * Settles once the run has gone. */
export async function yieldSecondRun(second: RustSecondRun): Promise<void> {
  if (second.run.closed) return;
  second.turn++;
  wait(second);
  await stopRustUpgrade(second.run, second.graceMs);
}

export async function closeSecondRun(second: RustSecondRun): Promise<void> {
  second.turn++;
  clearTimeout(second.timer);
  await closeRustUpgrade(second.run);
}
