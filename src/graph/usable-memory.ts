// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { dirname, join } from "node:path";

interface MemoryReadings {
  /** What the host has free, and what Node says is available. */
  readonly free: readonly number[];
  /** Each memory limit on this process, and what is used under it. */
  readonly limits: readonly { limit: number; used: number }[];
}

/** Linux control group limits, on this process's group and every parent's:
 * Node can miss a parent's limit, or the memory already used under it. */
function groupLimits(): MemoryReadings["limits"] {
  const found: { limit: number; used: number }[] = [];
  try {
    const own = /^0::(\/.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"));
    for (let group = own?.[1]; group; group = dirname(group)) {
      const folder = join("/sys/fs/cgroup", group);
      const read = (name: string) => {
        try {
          return readFileSync(join(folder, name), "utf8");
        } catch {
          return "";
        }
      };
      // Cached files the kernel drops when it needs the room are not in use.
      const cached = /^inactive_file (\d+)$/m.exec(read("memory.stat"))?.[1];
      const used = Number(read("memory.current")) - Number(cached ?? 0);
      for (const name of ["memory.max", "memory.high"])
        found.push({ limit: Number(read(name)), used });
      if (group === "/") break;
    }
  } catch {
    // No control groups here.
  }
  return found.filter(isLimit);
}
const isLimit = ({ limit }: { limit: number }) =>
  limit > 0 && limit < totalmem();

function readings(): MemoryReadings {
  const groups = groupLimits();
  return {
    // Node counts cached files as used: asked only where no limit was read.
    free: groups.length ? [freemem()] : [freemem(), process.availableMemory()],
    limits: [
      { limit: process.constrainedMemory(), used: process.memoryUsage.rss() },
      ...groups,
    ],
  };
}

/**
 * The memory, in bytes, this process may still use: the least of what the
 * host has free, what Node says is available and what each limit leaves. A
 * limit that is missing, zero or no smaller than the machine is none.
 */
export function usableMemory(
  { free, limits }: MemoryReadings = readings(),
): number {
  const left = limits
    .filter(isLimit)
    .map(({ limit, used }) => limit - (used || 0));
  return Math.max(0, Math.min(...free, ...left));
}
