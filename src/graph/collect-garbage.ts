// SPDX-License-Identifier: MIT
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

let collector: (() => void) | undefined;
/** A full garbage collection of this thread: where much was let go and much
 * is to come, which would otherwise come on top. */
export function collectGarbage(): void {
  if (!collector) {
    // The process runs without --expose-gc; this makes the collector
    // available to a context created after the flag is set.
    setFlagsFromString("--expose-gc");
    collector = runInNewContext("gc") as () => void;
  }
  collector();
}
