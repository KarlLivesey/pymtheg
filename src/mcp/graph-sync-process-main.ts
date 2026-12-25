// SPDX-License-Identifier: MIT
// The graph worker run as a child process (graph-sync-process.ts).
import "../shared/quiet-warnings.js";
import { totalmem } from "node:os";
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
  // A module may keep its program between syncs (the Rust analysis process
  // and its decoded facts), up to a sixty-fourth of the machine's memory in
  // stored JSON: 256 MiB on 16 GiB. Kept, it rests at three to six times
  // that (Vector: 214 MiB of facts, 0.6 to 1.2 GB), so at most about a
  // tenth of memory. Above it nothing is kept and each sync runs as before.
  // Its resolver setup, then its caches (stored links, labels), count beside
  // the facts; what does not fit is dropped and the program kept.
  // A module's decoded inputs (Go's) have the same bound where it is above
  // their own (session.ts), and rest at about twice their stored JSON.
  // This process ends when idle, and its memory with it.
  programBytes: Math.floor(totalmem() / 64),
  port: {
    on: (listener) => process.on("message", listener),
    post: (message) => process.send!(message),
    keeps: (alive) =>
      alive ? process.channel?.ref() : process.channel?.unref(),
  },
});
