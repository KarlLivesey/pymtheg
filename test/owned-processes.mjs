// SPDX-License-Identifier: MIT
// C-50 review: a test kills only a process it started. The pid must be an
// integer above 1 (never this process's group, every process or init), and
// its command line must carry a marker only this test's processes have: a
// path in the test's own scratch directory, as a whole argument or a path
// under it (never a substring of another argument, Sol review).
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const isProcessId = (pid) => Number.isInteger(pid) && pid > 1;
/** Whether `argument` is `marker` itself or a path under it. */
const carries = (argument, marker) =>
  argument === marker || argument.startsWith(marker.replace(/\/+$/, "") + "/");

/** Sends SIGKILL to `pid` (or its group, `group`) if it is the test's own. */
export function killOwned(pid, marker, { group = false } = {}) {
  if (!isProcessId(pid) || typeof marker !== "string" || !marker) return false;
  let commandLine;
  try {
    commandLine = readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch {
    return false; // gone, or not readable: not proved to be the test's
  }
  if (!commandLine.split("\0").some((part) => carries(part, marker)))
    return false;
  try {
    process.kill(group ? -pid : pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/**
 * SIGKILL to a child process this test spawned, through its own handle:
 * Node signals it only while it has not been reaped, so the pid is still
 * the child's.
 */
export function endChild(child) {
  if (child && child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
}

/**
 * Its [code, signal] once closed. Call it at spawn. There is no deadline: a
 * child that never closes is a hang, for the test runner to report.
 */
export function closing(child) {
  const closed = new Promise((resolve, reject) => {
    child.once("close", (...result) => resolve(result));
    child.once("error", reject);
  });
  closed.catch(() => {});
  return { wait: () => closed };
}

/** The environment variable this run's fixtures carry (`ownerEnvironment`). */
export const OWNER_VARIABLE = "PYMTHEG_TEST_OWNER";
/** A value unique to one test's processes, to set in their environment. */
export const ownerToken = () =>
  `${process.pid}-${randomUUID()}`;
/** Whether `pid`'s environment holds `OWNER_VARIABLE=token`. */
function ownedBy(pid, token) {
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf8")
      .split("\0")
      .includes(`${OWNER_VARIABLE}=${token}`);
  } catch {
    return false;
  }
}
/**
 * Kills every process this test started that carries `marker`, each with
 * its process group when it leads one (C-50 review, Sol: a fixture is found
 * by its own marker, not only by a pid it may never have reported).
 * Ownership is proved twice (second Sol review): the marker as a whole
 * argument or a path under it, and `token` in the process's environment,
 * which only this test's processes inherit.
 */
export function killMarked(marker, token) {
  // (Third Sol review: a reported pid, too, is checked for the token:
  // `killReported`.)
  if (typeof token !== "string" || !token) return;
  for (const entry of readdirSync("/proc"))
    if (/^\d+$/.test(entry) && Number(entry) !== process.pid) {
      const pid = Number(entry);
      if (!ownedBy(pid, token)) continue;
      if (!killOwned(pid, marker, { group: true })) killOwned(pid, marker);
    }
}

/**
 * Kills a process by a pid it reported (and its group, when it leads one)
 * only when ownership is proved as `killMarked` proves it: the marker as a
 * path on its command line and `token` in its environment (third Sol
 * review: a decoy that printed `{"pid":N}` with the scratch path as an
 * argument and no token was killed).
 */
export function killReported(pid, marker, token) {
  if (typeof token !== "string" || !token || !isProcessId(pid)) return false;
  if (!ownedBy(pid, token)) return false;
  return killOwned(pid, marker, { group: true }) || killOwned(pid, marker);
}
