// SPDX-License-Identifier: MIT
// The graph worker run as a child process (graph-sync-process.ts).
import "../shared/quiet-warnings.js";
import { jobChildGroups, mirrorChildGroups } from "../backends/child-groups.js";
import { controlLength } from "./graph-control.js";
import { serveGraphRequests } from "./graph-worker.js";

// Ends in order, so the exit kills the toolchain process groups it
// started (C-54), when asked to or when its parent has gone.
process.on("SIGTERM", () => process.exit(143));
process.on("disconnect", () => process.exit(0));
const childGroups = jobChildGroups();
// Listed where the parent kills them when this process ends, however it
// ends (a SIGKILL runs no exit hook).
mirrorChildGroups(process.argv[2]!);
serveGraphRequests({
  // Nothing sets its cancel flag: a cancel ends the process.
  shared: {
    control: new SharedArrayBuffer(
      controlLength * Int32Array.BYTES_PER_ELEMENT,
    ),
    childGroups,
  },
  port: {
    on: (listener) => process.on("message", listener),
    post: (message) => process.send!(message),
  },
});
