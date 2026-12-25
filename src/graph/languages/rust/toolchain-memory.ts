// SPDX-License-Identifier: MIT
/**
 * The memory of a run that someone waits for. rust-analyzer can take many
 * times what a machine has; without a watch the system ends programs of its
 * own choice then, or stands still. So the run is stopped before that. It is
 * remembered: a server makes runs by itself after an edit, and each would
 * fill the memory again. One that the user asks for is made in any case. (The
 * background's runs have a watch of their own, cli/rust-second-run.ts.)
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  leastFree,
  memoryWatch,
  usableMemory,
  wholeMemory,
} from "../../usable-memory.js";
import type { Unavailable } from "./toolchain-install.js";

interface Shortage {
  reason: string;
  /** What was free when the run began, in bytes. */
  had: number;
  /** The most that rust-analyzer held of it, if it was at work. */
  took?: number;
  /** How many in a row ran short. */
  times?: number;
}
const fileIn = (workDir: string) => join(workDir, "memory.json");
const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/**
 * What has to be free for one more run that nobody asks for: twice what the
 * last one held, but never more than it had, as another program may have taken
 * the rest. Undefined where it held nearly all that can ever be free here, or
 * where two in a row used up what they had.
 */
export function enoughFor(
  { had, took, times = 1 }: Omit<Shortage, "reason">,
  whole = wholeMemory(),
  reserve = leastFree(),
): number | undefined {
  if (
    took !== undefined &&
    (took + reserve >= 0.8 * whole || (times > 1 && took >= 0.75 * had))
  )
    return undefined;
  const enough = took === undefined ? had : Math.min(had, 2 * took + reserve);
  // With less it would be stopped at once.
  return Math.max(enough, 1.25 * reserve);
}

function saidOf(short: Shortage): string {
  const enough = enoughFor(short);
  const all = (short.took ?? 0) + leastFree() >= 0.8 * wholeMemory();
  return `${short.reason}. Links from the source are there. ${
    enough === undefined
      ? all
        ? "It needs more memory than this machine has"
        : "It ran short twice, and is not tried again by itself"
      : `It is tried again by itself once ${gigabytes(enough)} are free`
  }; "pymtheg graph index" tries it in any case`;
}

function kept(workDir: string): Shortage | undefined {
  try {
    return JSON.parse(readFileSync(fileIn(workDir), "utf8")) as Shortage;
  } catch {
    return undefined;
  }
}

/** Why a run that nobody asked for is not made now. */
export function heldBack(workDir: string): string | undefined {
  const short = kept(workDir);
  return short && usableMemory() < (enoughFor(short) ?? Infinity)
    ? saidOf(short)
    : undefined;
}

export type RunWatch = ReturnType<typeof runWatch>;
/** Watches one run: whatever it has at work is stopped when memory runs out. */
export function runWatch(workDir: string) {
  let memory: ReturnType<typeof memoryWatch> | undefined;
  let peak: number | undefined;
  return {
    /** From here on. Aborts when too little is left. */
    begin: (): AbortSignal => (memory ??= memoryWatch()).signal,
    /** The most rust-analyzer held. */
    took: (bytes: number | undefined) => void (peak = bytes),
    /** What came of it, once nothing of the run is at work any more. */
    end: (stopped: boolean): Unavailable | undefined => {
      const left = memory?.end();
      if (!memory || (stopped && left === undefined)) return undefined;
      if (!stopped) {
        rmSync(fileIn(workDir), { force: true });
        return undefined;
      }
      const tool = peak === undefined ? "cargo" : "rust-analyzer";
      const shortage = {
        reason: `${tool} was stopped before this machine ran out of memory: ${left! < 5e7 ? "hardly any was" : `${gigabytes(left!)} were`} left${peak === undefined ? "" : ` and it had taken ${gigabytes(peak)}`}`,
        had: memory.had,
        ...(peak === undefined ? {} : { took: peak }),
        times: (kept(workDir)?.times ?? 0) + 1,
      };
      try {
        writeFileSync(fileIn(workDir), JSON.stringify(shortage), {
          mode: 0o600,
        });
      } catch {
        // Then it is tried once more after an edit.
      }
      return { unavailable: saidOf(shortage) };
    },
  };
}
