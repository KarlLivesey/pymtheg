// SPDX-License-Identifier: MIT
/**
 * Whether a machine that is short of memory is still well. With a swap file
 * it can go on for long with little free, or come to a standstill: what is
 * free does not tell which. Linux says how much of the time programs stand
 * still for memory, for the machine and for each control group (`memory`
 * pressure); macOS has a level of its own, which `usableMemory` asks for.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The most of the time, in the last ten seconds, that programs may stand
 * still for memory while a run goes on. Runs that came to their end over a
 * swap file had up to 49 %, with other programs still quick to answer. */
const STANDSTILL = 0.7;
const SPAN_MS = 10_000;

const readText = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** This process's control group (version 2) and those around it, but the
 * root, which has no limits of its own. */
function groups(read: (path: string) => string): string[] {
  const found: string[] = [];
  const own = /^0::(\/.*)$/m.exec(read("/proc/self/cgroup"))?.[1];
  for (let group = own; group && group !== "/"; group = dirname(group))
    found.push(join("/sys/fs/cgroup", group));
  // A container sees its own group as the root.
  return [...found, "/sys/fs/cgroup"];
}

/** Follows a machine with a swap file. It is asked in short intervals, and
 * says each time whether to go on although little memory is free. */
export function swapWatch(
  /** What of the swap file stays free, in bytes. */
  least: number,
  read: (path: string) => string = readText,
  now: () => number = () => performance.now(),
  platform: string = process.platform,
): (free: number) => boolean {
  // There nothing counts as free once the system says it is short.
  if (platform === "darwin") return (free) => free > 0;
  const folders = groups(read);
  const pressures = [
    "/proc/pressure/memory",
    ...folders.map((folder) => join(folder, "memory.pressure")),
  ].filter((path) => read(path) !== "");
  /** What is left of the swap file, and of each limit on it. */
  const swapLeft = (): number =>
    Math.min(
      1024 *
        Number(/^SwapFree:\s+(\d+)/m.exec(read("/proc/meminfo"))?.[1] ?? 0),
      ...folders.flatMap((folder) => {
        const limit = Number(read(join(folder, "memory.swap.max")) || NaN);
        const used = Number(read(join(folder, "memory.swap.current")));
        return Number.isNaN(limit) ? [] : [limit - used];
      }),
    );
  const seen: { at: number; still: number[] }[] = [];
  return () => {
    // In microseconds, since the machine or the group began.
    const still = pressures.map((path) =>
      Number(/^some .*total=(\d+)/m.exec(read(path))?.[1] ?? 0),
    );
    const at = now();
    seen.push({ at, still });
    while (seen.length > 2 && at - seen[1]!.at >= SPAN_MS) seen.shift();
    const [first] = seen;
    const span = at - first!.at;
    // Not known, or not yet: what is free decides alone.
    if (!pressures.length || span < SPAN_MS / 5) return false;
    return (
      swapLeft() >= least &&
      still.every(
        (total, i) => (total - first!.still[i]!) / 1000 / span < STANDSTILL,
      )
    );
  };
}
