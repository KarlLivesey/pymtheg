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

/** The files of the first and the second version of Linux control groups. */
const VERSIONS = [
  {
    own: /^0::(\/.*)$/m,
    base: "/sys/fs/cgroup",
    limits: ["memory.max", "memory.high"],
    used: "memory.current",
    cached: /^(?:in)?active_file (\d+)$/gm,
  },
  {
    own: /^\d+:(?:[^:]*,)?memory(?:,[^:]*)?:(\/.*)$/m,
    base: "/sys/fs/cgroup/memory",
    limits: ["memory.limit_in_bytes"],
    used: "memory.usage_in_bytes",
    cached: /^total_(?:in)?active_file (\d+)$/gm,
  },
] as const;
const readText = (path: string) => readFileSync(path, "utf8");
/** Linux control group limits, on this process's group and every parent's:
 * Node can miss a parent's limit, or the memory already used under it. */
export function groupLimits(
  readFile: (path: string) => string = readText,
): MemoryReadings["limits"] {
  const found: { limit: number; used: number }[] = [];
  const read = (path: string) => {
    try {
      return readFile(path);
    } catch {
      return "";
    }
  };
  const groups = read("/proc/self/cgroup");
  for (const { own, base, limits, used, cached } of VERSIONS)
    for (let group = own.exec(groups)?.[1]; group; group = dirname(group)) {
      const folder = join(base, group);
      // Cached files are not in use: the kernel drops them when it needs the
      // room, as it counts for the whole machine too.
      const files = [
        ...read(join(folder, "memory.stat")).matchAll(cached),
      ].reduce((sum, [, bytes]) => sum + Number(bytes), 0);
      const inUse = Number(read(join(folder, used))) - files;
      for (const name of limits)
        found.push({ limit: Number(read(join(folder, name))), used: inUse });
      if (group === "/") break;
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

/** Of so much, what is kept: a tenth, but 256 MB at least and 2 GB at most. */
const reserveOf = (all: number): number =>
  Math.min(2e9, Math.max(256e6, all / 10));

/**
 * What stays free while a program that can take any amount works: a tenth of
 * what there is, but 256 MB at least and 2 GB at most. With less, a machine is
 * busy with its swap file, or ends programs of its own choice. rust-analyzer
 * was seen to take 129 MB in the time of a look, 500 MB in half a second.
 */
export const leastFree = (): number =>
  // Tests are not to depend on what else the machine does.
  Number(process.env.PYMTHEG_TEST_LEAST_FREE ?? reserveOf(wholeMemory()));

/**
 * Whether a run may go on with little memory free, over a swap file. On Linux
 * while the file, and what a control group may use of it, keeps a reserve as
 * the memory does. macOS has its file grow, and counts nothing as free once it
 * says that memory is short (macMemory).
 */
export function roomToSwap(
  free: number,
  read: (path: string) => string = readText,
  platform: string = process.platform,
): boolean {
  if (platform === "darwin") return free > 0;
  const text = (path: string) => {
    try {
      return read(path);
    } catch {
      return "";
    }
  };
  const all = text("/proc/meminfo");
  const kilobytes = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(all)?.[1] ?? 0);
  const files = [
    { size: kilobytes("SwapTotal") * 1024, left: kilobytes("SwapFree") * 1024 },
  ];
  const [{ own, base }, older] = VERSIONS;
  // The first version of control groups does not say so in the same way.
  if (older.own.test(text("/proc/self/cgroup")) && groupLimits(text).length)
    return false;
  for (
    let group = own.exec(text("/proc/self/cgroup"))?.[1];
    group;
    group = dirname(group)
  ) {
    const size = Number(text(join(base, group, "memory.swap.max")) || NaN);
    const used = Number(text(join(base, group, "memory.swap.current")));
    if (!Number.isNaN(size)) files.push({ size, left: size - used });
    if (group === "/") break;
  }
  return files.every(({ size, left }) => size > 0 && left >= reserveOf(size));
}

/** The watches at work in this process, the last one begun at the end. */
const watches: object[] = [];
/** Until when what one of them stopped is giving its memory back. */
let givingBack = 0;

/**
 * Follows what is free, and aborts its signal once that is too little and no
 * swap file has room. Of
 * several at once the last one begun does so first, and the others go on
 * if that was enough.
 */
export function memoryWatch(
  usable: () => number = usableMemory,
  least = leastFree(),
  // Nor are they to depend on its swap file (leastFree).
  goesOn: (
    free: number,
  ) => boolean = process.env.PYMTHEG_TEST_LEAST_FREE === undefined
    ? roomToSwap
    : () => false,
) {
  const had = usable();
  const short = new AbortController();
  let left: number | undefined;
  let timer: ReturnType<typeof setTimeout>;
  /** The next look: seldom while much is free, and on macOS, which is asked
   * by commands of its own. */
  const wait = (free: number) => {
    const seldom = free > 4 * least || process.platform === "darwin";
    timer = setTimeout(look, seldom ? 500 : 100);
    timer.unref();
  };
  const look = () => {
    const free = usable();
    if (
      free >= least ||
      goesOn(free) ||
      watches.at(-1) !== short ||
      performance.now() < givingBack
    )
      return wait(free);
    left = free;
    givingBack = performance.now() + 500;
    leave();
    short.abort();
  };
  const leave = () => {
    clearTimeout(timer);
    const at = watches.indexOf(short);
    if (at >= 0) watches.splice(at, 1);
  };
  wait(had);
  watches.push(short);
  return {
    /** What was free when it began. */
    had,
    signal: short.signal,
    /** Ends it; what was left where that was too little. */
    end: (): number | undefined => {
      leave();
      return left;
    },
  };
}
