// SPDX-License-Identifier: MIT
// An index worker (child-worker.ts) whose own child holds its channel for a
// moment longer than it lives: its exit is seen before its channel ends. Run
// by itself, it is the process that waits for such a worker.
import { spawn } from "node:child_process";
import { startChildWorker } from "../../dist/graph/child-worker.js";

if (process.send)
  process.once("message", () => {
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 200)"], {
      stdio: ["ignore", "ignore", "ignore", process.channel.fd],
    });
    process.send("done", () => process.kill(process.pid, "SIGKILL"));
  });
else {
  // More than a channel takes at once.
  const input = "i".repeat(5_000_000);
  await new Promise((exit) =>
    startChildWorker(new URL(import.meta.url), [], 64, {
      message: () => {},
      exit,
    }).send(input),
  );
  console.log("waited");
}
