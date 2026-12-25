// SPDX-License-Identifier: MIT
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { dirname, join } from "node:path";

interface MemoryReadings {
  /** What the host can give: each reading of it. */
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

/**
 * What macOS can give without compressing or swapping what a program holds:
 * free pages, pages that only repeat a file on the disk, and pages their
 * owner marked as droppable. macOS leaves hardly a page free, whatever it
 * could give. Node's own figure is the free pages alone (up to 24.15 and in
 * 25), or counts all inactive pages, programs' own data among them: 1.6 GB
 * on a Mac of 7 GB with 3.4 GB swapped out. None once macOS itself says it
 * is short of memory. Where either cannot be read, what is free.
 */
export function macMemory(run: (command: string) => string): number {
  const statistics = run("/usr/bin/vm_stat");
  const pages = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(statistics)?.[1]);
  const given =
    Number(/page size of (\d+) bytes/.exec(statistics)?.[1]) *
    (pages("Pages free") +
      pages("File-backed pages") +
      pages("Pages purgeable"));
  if (!(given > 0)) return freemem();
  const level = run(
    "/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level",
  ).trim();
  // Its warning and critical levels, then the normal one.
  if (level === "2" || level === "4") return 0;
  return level === "1" ? given : freemem();
}
/** What a program says; nothing where it fails or takes more than a second:
 * the thread that serves Studio or an MCP client waits for it. */
const output = (command: string) => {
  const [program, ...args] = command.split(" ");
  const { status, stdout } = spawnSync(program!, args, {
    encoding: "utf8",
    timeout: 1000,
    killSignal: "SIGKILL",
  });
  return status === 0 ? stdout : "";
};

function readings(): MemoryReadings {
  const groups = groupLimits();
  return {
    // Node counts cached files as used: asked only where no limit was read.
    free:
      process.platform === "darwin"
        ? [macMemory(output)]
        : groups.length
          ? [freemem()]
          : [freemem(), process.availableMemory()],
    limits: [
      { limit: process.constrainedMemory(), used: process.memoryUsage.rss() },
      ...groups,
    ],
  };
}

/** The most this process could ever have: the machine's memory, or the least
 * limit on it. */
export const wholeMemory = (): number =>
  Math.min(
    totalmem(),
    ...readings()
      .limits.filter(isLimit)
      .map((l) => l.limit),
  );

/**
 * The memory, in bytes, this process may still use: the least of what the
 * host can give, what Node says is available (but see `macMemory`) and what
 * each limit leaves. A limit that is missing, zero or no smaller than the
 * machine is none. It is all there is: who starts workers leaves half.
 */
export function usableMemory(
  { free, limits }: MemoryReadings = readings(),
): number {
  const left = limits
    .filter(isLimit)
    .map(({ limit, used }) => limit - (used || 0));
  return Math.max(0, Math.min(...free, ...left));
}
