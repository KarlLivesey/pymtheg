// SPDX-License-Identifier: MIT
// The native TypeScript compiler (7.1) as a child process that cannot harm
// the machine it runs on:
// - It ends when this thread closes it, when the owner of the run kills the
//   run's process groups (a cancel), when this thread ends, and when this
//   process dies without running another line. For the last two a shell
//   waits, in the compiler's own process group, on a pipe only this thread
//   holds: once the pipe closes, it kills the group. On Windows a child
//   that is not detached is in a job that ends with this process.
// - It has a memory budget: past it the compiler collects harder, and well
//   past it the system refuses it memory and it ends. On Linux it is also the
//   first process the kernel ends when the machine runs out.
// - It reads no file: its own file access is refused, and the texts and the
//   library declarations are handed to it.
// Where it cannot run (no package for this platform, no shell, no memory)
// there is no compiler process, and the caller uses the present compiler.
import { spawn, type ChildProcess } from "node:child_process";
import { openSync, closeSync, readdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { API } from "typescript-native/sync";
import type * as Sync from "typescript-native/sync";
import type * as FileSystem from "typescript-native/fs";
import {
  forgetChildGroup,
  isChildGroupRecorded,
  killGroup,
  recordChildGroup,
} from "../../../backends/child-groups.js";
import { usableMemory } from "../../usable-memory.js";
import { compilerTransport } from "./compiler-transport.js";

/** The compiler process ended before it answered. */
export class CompilerEnded extends Error {
  constructor(
    /** Ended by the run's owner (a cancel): nothing may be started again. */
    readonly cancelled: boolean,
    /** It answered what cannot be read, and may still run. */
    readonly garbled = false,
  ) {
    super("The TypeScript compiler process ended before it answered");
  }
}

/** How a process ended: with a code of its own, or by a signal. */
export type Ending = {
  code: number | null;
  signal: NodeJS.Signals | null;
};

export interface CompilerProcess {
  readonly pid: number;
  readonly api: API;
  /** A complete file system for a snapshot: `files` and the library. */
  fileSystem(
    files: Iterable<readonly [path: string, text: string]>,
  ): ReturnType<typeof FileSystem.createFileSystem>;
  /** The names of its syntax kinds, by number. */
  readonly kinds: Readonly<Record<number, string>>;
  /** The folder it knows its library by, and that library's texts. */
  readonly libraryFolder: string;
  libraryText(name: string): string | undefined;
  /** How the process ended, once it has: keeps this process waiting. */
  ended(): Promise<Ending>;
  /** Ends the process and whatever it started. */
  close(): void;
}

/** The least memory worth starting it with, and the most it is given. */
const LEAST_MB = 512;
const MOST_MB = 8192;
/**
 * Address space past the budget before the system refuses more: what the
 * compiler's runtime reserves and does not use, and room to finish a
 * collection.
 */
const BEYOND_BUDGET_MB = 2048;

const FILE_ACCESS = [
  "readFile",
  "fileExists",
  "directoryExists",
  "getAccessibleEntries",
  "realpath",
  "stat",
  "writeFile",
  "removeFile",
];
const ARGUMENTS = [
  "--api",
  "--cwd",
  "/",
  "--useCaseSensitiveFileNames=true",
  `--callbacks=${FILE_ACCESS.map((name) => `${name}:error`).join(",")}`,
];

/**
 * Becomes the compiler ($2 and on) with $1 KiB of address space at most,
 * leaving behind the shell that waits on descriptor 3. `$$` is the group's
 * leader: this shell, then the compiler.
 */
const SUPERVISED = `
(read -r _; kill -9 -$$) <&3 3<&- >/dev/null 2>&1 &
exec 3<&-
{ echo 1000 >/proc/self/oom_score_adj; } 2>/dev/null
ulimit -v "$1" 2>/dev/null
shift
exec "$@"`;

interface Installed {
  readonly executable: string;
  readonly client: Client;
  readonly libraryFolder: string;
  /** The library's declarations, by name. */
  readonly library: ReadonlyMap<string, string>;
}
/** What scripts/native-client.mjs bundles. */
type Client = Pick<typeof Sync, "API"> &
  Pick<typeof FileSystem, "createFileSystem"> & {
    readonly version: string;
    readonly SyntaxKind: Readonly<Record<number, string>>;
  };

let installed: Installed | null | undefined;
/** The client and the program for this platform, or null without them. */
function findInstalled(): Installed | null {
  try {
    const load = createRequire(import.meta.url);
    const client = load("../../../typescript-native/api.js") as Client;
    const manifest = load.resolve(
      `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
    );
    const { version } = load(manifest) as { version: string };
    // The two sides speak an unversioned protocol of one release.
    if (version !== client.version) return null;
    const beside = join(dirname(manifest), "lib");
    return {
      executable: join(
        beside,
        process.platform === "win32" ? "tsc.exe" : "tsc",
      ),
      client,
      libraryFolder: beside.replaceAll("\\", "/"),
      library: new Map(
        readdirSync(beside)
          .filter((name) => name.endsWith(".d.ts"))
          .sort()
          .map((name) => [name, readFileSync(join(beside, name), "utf8")]),
      ),
    };
  } catch {
    // Not installed (an optional dependency), or none for this platform.
    return null;
  }
}

type Started = {
  child: ChildProcess;
  pipes: { read: number; write: number };
  release: () => void;
};

/** On Linux and macOS: supervised, in a process group of its own. `made` is
 * told of the process before anything waits for it. */
function startSupervised(
  executable: string,
  env: NodeJS.ProcessEnv,
  budgetMb: number,
  made: (child: ChildProcess) => void,
): Started | undefined {
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      SUPERVISED,
      "sh",
      String((budgetMb + BEYOND_BUDGET_MB) * 1024),
      executable,
      ...ARGUMENTS,
    ],
    { stdio: ["pipe", "pipe", "ignore", "pipe"], detached: true, env },
  );
  // A program that cannot start says so later; without a listener it throws.
  child.on("error", () => {});
  made(child);
  type Piped = {
    _handle?: { fd: number; setBlocking?: (on: boolean) => void };
    unref(): void;
  };
  const [input, output, , held] = child.stdio as unknown as Piped[];
  if (child.pid === undefined || !input?._handle || !output?._handle)
    return undefined;
  // Read and written by this thread itself, as TypeScript's own client does:
  // Node's streams would need the event loop between a question and its
  // answer. They stay open, unread, for as long as the process is kept.
  for (const pipe of [input, output]) pipe._handle!.setBlocking?.(true);
  for (const pipe of [input, output, held]) pipe?.unref();
  return {
    child,
    pipes: { read: output._handle.fd, write: input._handle.fd },
    release: () => {
      for (const stream of child.stdio) stream?.destroy();
    },
  };
}

/** Tries to open the compiler's pipe on Windows, 10 ms apart: half a minute. */
const WINDOWS_TRIES = 3000;
/** On Windows, where a child's standard pipes have no descriptor to read. */
function startOnWindows(
  executable: string,
  env: NodeJS.ProcessEnv,
  made: (child: ChildProcess) => void,
): Started | undefined {
  const pipe = `\\\\.\\pipe\\pymtheg-compiler-${process.pid}-${randomBytes(16).toString("hex")}`;
  const child = spawn(executable, [...ARGUMENTS, "--pipe", pipe], {
    stdio: "ignore",
    windowsHide: true,
    env,
  });
  child.on("error", () => {});
  made(child);
  if (child.pid === undefined) return undefined;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let left = WINDOWS_TRIES; left > 0; left--)
    try {
      const fd = openSync(pipe, "r+");
      return {
        child,
        pipes: { read: fd, write: fd },
        release: () => closeSync(fd),
      };
    } catch {
      Atomics.wait(pause, 0, 0, 10);
    }
  child.kill("SIGKILL");
  return undefined;
}

/**
 * Starts a compiler process with a budget of `memoryMb` (by default half of
 * what this process may still use), or answers undefined where it cannot run.
 */
export function startCompiler(
  memoryMb = Math.min(MOST_MB, Math.floor(usableMemory() / 2 / 2 ** 20)),
): CompilerProcess | undefined {
  if (memoryMb < LEAST_MB) return undefined;
  installed ??= findInstalled();
  if (!installed) return undefined;
  const { executable, client, library, libraryFolder } = installed;
  // Nothing of the user's environment reaches it. Two threads and a late
  // collection cost the least processor time measured.
  const env = {
    GOMEMLIMIT: `${memoryMb}MiB`,
    GOGC: "400",
    GOMAXPROCS: "2",
    ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }),
  };
  /** Its place among the run's process groups, taken as it is made. */
  const taken: { slot: number | "full"; pid?: number } = { slot: -1 };
  const made = ({ pid }: ChildProcess) => {
    if (pid !== undefined)
      Object.assign(taken, { pid, slot: recordChildGroup(pid) });
  };
  const started =
    process.platform === "win32"
      ? startOnWindows(executable, env, made)
      : startSupervised(executable, env, memoryMb, made);
  if (!started) {
    if (taken.pid !== undefined) {
      killGroup(taken.pid);
      if (taken.slot !== "full") forgetChildGroup(taken.slot, taken.pid);
    }
    return undefined;
  }
  const { child, pipes, release } = started;
  const pid = child.pid!;
  const { slot } = taken;
  let closed = false;
  const ending = new Promise<Ending>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const close = () => {
    if (closed) return;
    closed = true;
    killGroup(pid);
    if (slot !== "full") forgetChildGroup(slot, pid);
    release();
  };
  if (slot === "full") {
    close();
    return undefined;
  }
  child.unref();
  const lost = (garbled: boolean) =>
    // The owner empties the slot of each group it kills.
    new CompilerEnded(
      !closed && slot >= 0 && !isChildGroupRecorded(slot, pid),
      garbled,
    );
  const api = new client.API({
    transport: compilerTransport(pipes, lost, close),
  });
  try {
    // Any answer will do: a program this system will not run gives none.
    api.getDefaultFormatCodeSettings();
  } catch (error) {
    close();
    if (error instanceof CompilerEnded && error.cancelled) throw error;
    return undefined;
  }
  return {
    pid,
    api,
    fileSystem: (files) =>
      client.createFileSystem([
        ...files,
        ...[...library].map(
          ([name, text]) => [`${libraryFolder}/${name}`, text] as const,
        ),
      ]),
    kinds: client.SyntaxKind,
    libraryFolder,
    libraryText: (name) => library.get(name),
    ended: () => {
      child.ref();
      return ending;
    },
    close,
  };
}

/** What `inParts` did: each part that was answered, and what never was. */
export type Parts<Item, Result> = {
  answered: { items: readonly Item[]; result: Result }[];
  failed: Item[];
};

/**
 * Runs `work` on all `items` with one compiler process. When the process
 * crashes, each half of the items is run again on a new one, and so on down
 * to the item that ends it alone, which fails; every other item is answered.
 * A process ended from outside (a signal: a cancel, or a machine out of
 * memory) is no item's fault and throws `CompilerEnded`, as does one that
 * cannot be started again. Undefined where no compiler process can run.
 */
export async function inParts<Item, Result>(
  items: readonly Item[],
  work: (compiler: CompilerProcess, items: readonly Item[]) => Result,
  start: () => CompilerProcess | undefined = startCompiler,
): Promise<Parts<Item, Result> | undefined> {
  const done: Parts<Item, Result> = { answered: [], failed: [] };
  const waiting = items.length ? [items] : [];
  let compiler = start();
  if (!compiler) return undefined;
  try {
    for (let part = waiting.pop(); part; part = waiting.pop()) {
      compiler ??= start();
      if (!compiler) throw new CompilerEnded(false);
      try {
        done.answered.push({ items: part, result: work(compiler, part) });
      } catch (error) {
        if (!(error instanceof CompilerEnded) || error.cancelled) throw error;
        // One that answers what cannot be read still runs: ended here, its
        // signal is ours.
        if (error.garbled) compiler.close();
        const { signal } = await compiler.ended();
        compiler.close();
        compiler = undefined;
        if (signal && !error.garbled) throw error;
        const half = Math.ceil(part.length / 2);
        if (part.length === 1) done.failed.push(part[0]!);
        else waiting.push(part.slice(half), part.slice(0, half));
      }
    }
    return done;
  } finally {
    compiler?.close();
  }
}
