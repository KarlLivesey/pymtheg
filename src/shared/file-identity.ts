// SPDX-License-Identifier: MIT
// It stands alone for the worker that reads the code (code-graph-worker.ts):
// beside the plan's store it would load all of that before a first answer.
import { statSync } from "node:fs";

/** A file's device and inode: which file a path names now, or null. */
export function fileIdentity(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    return `${s.dev}:${s.ino}`;
  } catch {
    return null;
  }
}
