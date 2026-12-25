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
import { memoryWatch, usableMemory } from "../../usable-memory.js";
import type { Unavailable } from "./toolchain-install.js";

interface Shortage {
  reason: string;
  /** What was free when the run began, in bytes. */
  had: number;
  /** How many ran short, one after the other. */
  times: number;
}
/** Another program may have taken the memory: one more is worth it then. */
const TIMES = 2;
const fileIn = (workDir: string) => join(workDir, "memory.json");
const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

const saidOf = ({ reason, had, times }: Shortage): string =>
  `${reason}. Links from the source are there. ${
    times < TIMES
      ? `It is tried once more by itself when ${gigabytes(had)} are free again`
      : "It is not tried again by itself"
  }; "pymtheg graph index" tries it in any case`;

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
  return short && (short.times >= TIMES || usableMemory() < short.had)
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
        reason: `${tool} was stopped before this machine ran out of memory: ${gigabytes(left!)} were left${peak === undefined ? "" : ` and it had taken ${gigabytes(peak)}`}`,
        had: memory.had,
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
