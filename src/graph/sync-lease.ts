// SPDX-License-Identifier: MIT
/**
 * Auto-sync: which process keeps a project's index current. Several
 * long-lived processes may serve one project (an MCP server per agent,
 * Studio); one holds the lease and syncs on every change, the others read
 * and take the lease over when its holder is gone. The lease is a file
 * created exclusively, naming its holder; the holder renews it, and a lease
 * whose holder has exited, or that has not been renewed for `staleMs`, is
 * taken over. Correctness never rests on the lease: concurrent index runs
 * are already safe (C-62); the lease keeps them from doing the same work.
 */
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

export interface SyncLease {
  readonly path: string;
  readonly staleMs: number;
  readonly clock: () => number;
  held: boolean;
}

export const leaseRenewMs = 30_000;

export function syncLease(
  path: string,
  options: { staleMs?: number; clock?: () => number } = {},
): SyncLease {
  return {
    path,
    staleMs: options.staleMs ?? 4 * leaseRenewMs,
    clock: options.clock ?? Date.now,
    held: false,
  };
}

/**
 * Takes the lease if it is free or its holder is gone; true when held,
 * false when another process holds it. Throws, naming the folder, when the
 * lease cannot be written at all: nobody could store an index there.
 */
export function acquireLease(lease: SyncLease): boolean {
  if (lease.held) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(dirname(lease.path), { recursive: true });
      const fd = openSync(lease.path, "wx", 0o600);
      try {
        writeSync(
          fd,
          JSON.stringify({ pid: process.pid, host: hostname() }) + "\n",
        );
      } finally {
        closeSync(fd);
      }
      lease.held = true;
      return true;
    } catch (error) {
      const { code, path } = error as NodeJS.ErrnoException;
      if (code !== "EEXIST")
        throw Error(
          `The code graph cannot be stored: ${path ?? dirname(lease.path)} cannot be written (${code ?? "error"}). Make the project folder writable, or work in a writable copy.`,
          { cause: error },
        );
    }
    if (!abandoned(lease)) return false;
    try {
      unlinkSync(lease.path);
    } catch {
      // Another process removed it first: try again.
    }
  }
  return false;
}

/** Renews a held lease; false if it was taken over meanwhile. */
export function renewLease(lease: SyncLease): boolean {
  if (!lease.held) return false;
  if (holder(lease)?.pid !== process.pid) {
    lease.held = false;
    return false;
  }
  const now = new Date(lease.clock());
  try {
    utimesSync(lease.path, now, now);
  } catch {
    lease.held = false;
  }
  return lease.held;
}

export function releaseLease(lease: SyncLease): void {
  if (!lease.held) return;
  lease.held = false;
  if (holder(lease)?.pid !== process.pid) return;
  try {
    unlinkSync(lease.path);
  } catch {
    // Already gone.
  }
}

/** The process that holds the lease, as its file names it. */
export function holder(
  lease: SyncLease,
): { pid: number; host: string } | undefined {
  try {
    const value = JSON.parse(readFileSync(lease.path, "utf8")) as {
      pid?: unknown;
      host?: unknown;
    };
    return typeof value.pid === "number" && typeof value.host === "string"
      ? { pid: value.pid, host: value.host }
      : undefined;
  } catch {
    return undefined;
  }
}

/** A lease no live process renews. */
function abandoned(lease: SyncLease): boolean {
  let renewed: number;
  try {
    renewed = statSync(lease.path).mtimeMs;
  } catch {
    return true;
  }
  if (lease.clock() - renewed > lease.staleMs) return true;
  const named = holder(lease);
  // A lease still being written names no one yet.
  if (!named) return lease.clock() - renewed > 2_000;
  if (named.host !== hostname()) return false;
  try {
    process.kill(named.pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
