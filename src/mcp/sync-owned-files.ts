// SPDX-License-Identifier: MIT
// Files auto-sync and its sync process own in the project's rebuildable
// storage (the notice count, the process groups): named for their owner,
// `<base>.<identity>.<pid>.<id>`, and swept when that owner has gone.
// The identity names where the pid means something: the host and its pid
// namespace. A process in another namespace (a container sharing the
// project) has pids this one cannot see, so only files of this identity
// are swept, and none when it cannot be read.
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readlinkSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { isProcessId } from "../backends/child-groups.js";

let known: string | null | undefined;
/** This process's host and pid namespace, as 12 hex digits, or null where
 * the namespace cannot be read (no /proc). */
export function ownerIdentity(): string | null {
  if (known !== undefined) return known;
  try {
    const namespace = /^pid:\[(\d+)\]$/.exec(readlinkSync("/proc/self/ns/pid"));
    known = namespace
      ? createHash("sha256")
          .update(`${hostname()}\0${namespace[1]}`)
          .digest("hex")
          .slice(0, 12)
      : null;
  } catch {
    known = null;
  }
  return known;
}

/** A new file name of this owner's beside `base` (a storage path). */
export const ownedFile = (base: string) =>
  `${base}.${ownerIdentity() ?? "unknown"}.${process.pid}.${randomUUID()}`;

/**
 * Removes the files of `bases` (storage paths in one folder) whose owner,
 * of this identity, is no longer live: a process that ended without
 * stopping its sync leaves its own behind. Only exact names are touched (a
 * writer's own `.<pid>.tmp` staging copy included); a live owner's, another
 * identity's or one that cannot be removed is left as it is.
 */
export function sweepOwnedFiles(bases: readonly string[]): void {
  const identity = ownerIdentity();
  if (!identity || !bases.length) return;
  const folder = dirname(bases[0]!);
  const owned = new RegExp(
    `^(?:${bases.map((base) => escape(basename(base))).join("|")})\\.${identity}\\.(\\d+)\\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\\.\\d+\\.tmp)?$`,
  );
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    const owner = Number(owned.exec(name)?.[1]);
    if (!isProcessId(owner) || live(owner)) continue;
    try {
      rmSync(join(folder, name), { force: true });
    } catch {
      // Left for a later sweep: cleaning up never stops a sync starting.
    }
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const live = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Live, but another user's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
