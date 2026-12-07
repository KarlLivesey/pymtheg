// SPDX-License-Identifier: MIT
/**
 * A standalone install (install.sh) keeps each version in its own folder
 * under `<root>/versions/` and prunes old ones. A running process marks the
 * version it runs from as in use with `<root>/.in-use/<pid>`, holding the
 * version's folder name, so the installer never deletes it while the process
 * lives. The launcher (scripts/release/pymtheg.sh) writes the mark before it
 * resolves `current`; this covers processes started without it, such as the
 * graph daemon, whose parent's mark covers them until they write their own.
 * A mark left by a crash names a process that no longer exists, and the
 * installer ignores it. Windows needs no mark: a folder holding a running
 * node.exe cannot be renamed, which install.ps1 checks before deleting.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export function markVersionInUse(
  bundle = process.env.PYMTHEG_BUNDLE,
  pid = process.pid,
): void {
  if (!bundle || process.platform === "win32") return;
  const versions = dirname(bundle),
    root = dirname(versions);
  if (
    basename(versions) !== "versions" ||
    !existsSync(join(root, ".pymtheg-install"))
  )
    return;
  const marks = join(root, ".in-use"),
    mark = join(marks, String(pid)),
    text = basename(bundle) + "\n";
  try {
    mkdirSync(marks, { recursive: true });
    writeFileSync(mark, text);
  } catch {
    // An install folder this process cannot write: no mark, as before.
    return;
  }
  process.on("exit", () => {
    try {
      if (readFileSync(mark, "utf8") === text) unlinkSync(mark);
    } catch {
      // Already gone.
    }
  });
}
