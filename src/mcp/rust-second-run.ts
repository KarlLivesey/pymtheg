// SPDX-License-Identifier: MIT
/**
 * The Rust run with every feature on, made by the process that watches the
 * project once its first answers stand and nothing was edited for a while.
 * It is a `pymtheg graph index` of its own (cli/rust-second-run.ts), started
 * only where it is wanted and has the memory. An edit, or an explicit index
 * that has something to do, ends it before anything else writes the graph;
 * so does closing the project.
 */
import type { ToolchainState } from "../graph/command-toolchain.js";
import {
  memoryLeftFree,
  noteSecondRunEnded,
  secondRunEnded,
  secondRunView,
} from "../graph/rust-second-run.js";
import * as graphStore from "../graph/store.js";
import { usableMemory } from "../graph/usable-memory.js";
import { loadConfig } from "../project/config.js";
import { readLocalTrust } from "../project/local-trust.js";
import { graphToolchains } from "../shared/config.js";
import { storagePath } from "../storage/local.js";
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

/** Whether to start it; `later` while only memory is short. */
type Verdict = "start" | "later" | "no";

export interface RustSecondRun {
  readonly run: RustUpgrade;
  readonly quietMs: number;
  /** A sync, an explicit index or the default run is at work: its answers
   * come first. */
  readonly busy: () => boolean;
  readonly wanted: () => Promise<Verdict>;
  /** It broke off twice with no edit between: it is not tried again. */
  readonly gaveUp: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Moves with each edit and at the close: what was asked before is void. */
  turn: number;
  /** Runs in this turn that broke off or were killed from outside. */
  broken: number;
}

/** The Rust route as the last complete index left it. */
function publishedRust(root: string) {
  const store = graphStore.openSqliteGraphStore(
    storagePath(root, "graph"),
    undefined,
    { readOnly: true },
  );
  try {
    return (graphStore.publishedToolchain(store) as ToolchainState | undefined)
      ?.rust;
  } finally {
    graphStore.close(store);
  }
}

/** Asked before anything is started: settings, trust, what waits, memory. */
async function wantedIn(root: string): Promise<Verdict> {
  try {
    const { config } = await loadConfig(root);
    const setting = config.graph?.rustAllFeatures;
    if (setting !== undefined) return "no";
    if (!graphToolchains(config, await readLocalTrust(root)).rust) return "no";
    const rust = publishedRust(root);
    const view = secondRunView(rust, {
      setting,
      ended: secondRunEnded(root, rust?.key),
      running: false,
      usableBytes: usableMemory,
      leftFree: memoryLeftFree(),
    });
    return view?.ready ? "start" : view?.short ? "later" : "no";
  } catch {
    // No graph, or settings that cannot be read.
    return "no";
  }
}

function noteBroken(root: string): void {
  try {
    const key = publishedRust(root)?.key;
    if (key) noteSecondRunEnded(root, key, "it was broken off twice");
  } catch {
    // Nothing to note it for.
  }
}

export const createRustSecondRun = (
  root: string,
  busy: () => boolean,
  options: {
    launch?: RustUpgrade["launch"];
    quietMs?: number;
    wanted?: () => Promise<Verdict>;
    gaveUp?: () => void;
  } = {},
): RustSecondRun => ({
  run: createRustUpgrade(
    root,
    options.launch ?? ((at) => launchIndex(at, RUST_SECOND_RUN)),
  ),
  quietMs: options.quietMs ?? quietMs(),
  busy,
  wanted: options.wanted ?? (() => wantedIn(root)),
  gaveUp: options.gaveUp ?? (() => noteBroken(root)),
  timer: undefined,
  turn: 0,
  broken: 0,
});

function wait(second: RustSecondRun): void {
  clearTimeout(second.timer);
  second.timer = setTimeout(() => void look(second), second.quietMs);
  second.timer.unref();
}

async function look(second: RustSecondRun): Promise<void> {
  // On a large project that can take longer than the quiet time.
  if (second.busy()) return wait(second);
  const { turn } = second;
  const verdict = await second.wanted();
  if (turn !== second.turn || verdict === "no") return;
  if (verdict === "later" || second.busy()) return wait(second);
  upgradeAfter(second.run, "stale", true);
  await second.run.exited;
  if (turn !== second.turn) return;
  if (second.run.failed && ++second.broken > 1) return second.gaveUp();
  // Once it is done nothing waits any more, and that look is the last.
  wait(second);
}

/** Something was edited, or is to be indexed: ends a run and waits anew.
 * Settles once the run has gone. */
export async function yieldSecondRun(second: RustSecondRun): Promise<void> {
  if (second.run.closed) return;
  second.turn++;
  second.broken = 0;
  wait(second);
  await stopRustUpgrade(second.run);
}

export async function closeSecondRun(second: RustSecondRun): Promise<void> {
  second.turn++;
  clearTimeout(second.timer);
  await closeRustUpgrade(second.run);
}
