// SPDX-License-Identifier: MIT
// What is wrong with the designs, by the last check there was of each: Home
// starts none.
import type { StudioRun } from "../../../src/studio/protocol";
import { reportCounts } from "../app-helpers";

export interface DesignTrouble {
  run: StudioRun;
  file: string;
  says: string;
}

const counted = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

export function designTroubles(
  /** Newest first. */
  runs: readonly StudioRun[],
  /** The designs there are now. */
  files: readonly { path: string }[],
  /** Whether a file it read was changed since. */
  changed: (run: StudioRun) => boolean,
): DesignTrouble[] {
  const there = new Set(files.map(({ path }) => path));
  const troubles: DesignTrouble[] = [];
  for (const run of runs) {
    const { file } = run.request;
    if (run.status !== "completed" || !run.report || !there.delete(file))
      continue;
    const { findings, pending } = reportCounts(run.report);
    if (changed(run))
      troubles.push({ run, file, says: "not checked since it changed" });
    else if (findings || pending)
      troubles.push({
        run,
        file,
        says: [
          findings ? counted(findings, "finding", "findings") : "",
          pending ? counted(pending, "check", "checks") + " not settled" : "",
        ]
          .filter(Boolean)
          .join(", "),
      });
  }
  return troubles;
}
