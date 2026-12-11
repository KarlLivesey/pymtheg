// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Resolves once `pid` is in one of `states` (or gone, with `allowGone`):
 * observes the kernel state rather than guessing how fast a signal is
 * delivered. There is no deadline; a state that never comes is a hang.
 */
export async function processState(
  pid: number,
  states: readonly string[],
  allowGone = false,
): Promise<void> {
  for (;;) {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(")") + 2)[0];
      if (states.includes(state!)) return;
    } catch (error) {
      if (
        allowGone &&
        ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code!)
      )
        return;
      throw error;
    }
  }
}

/**
 * `pid`'s state letter (R, S, T, Z, ...), or undefined when it is gone or
 * its state cannot be read. Linux reads `<proc>/<pid>/stat`; a system
 * without that /proc (macOS, the BSDs) asks `ps -o stat=`, which prints the
 * same letters. `proc` is a parameter so a missing /proc can be simulated.
 */
function stateLetter(pid: number, proc: string): string | undefined {
  if (existsSync(join(proc, "self", "stat"))) {
    try {
      const stat = readFileSync(join(proc, String(pid), "stat"), "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2)[0];
    } catch {
      return undefined;
    }
  }
  try {
    const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return stat ? stat[0] : undefined;
  } catch {
    return undefined; // ps exits non-zero when there is no such process
  }
}

/**
 * Whether `pid` is a running process: it exists and is not a zombie. A
 * state that cannot be read counts as not running, so a dead process never
 * passes as alive.
 */
export function running(pid: unknown, proc = "/proc"): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 1) return false;
  try {
    process.kill(pid as number, 0);
  } catch {
    return false;
  }
  const state = stateLetter(pid as number, proc);
  return state !== undefined && state !== "Z";
}
