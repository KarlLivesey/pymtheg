// SPDX-License-Identifier: MIT
import "../../../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { rustPhases } from "./index.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import type {
  PartMessage,
  PhaseMessage,
  PhaseRequest,
} from "./phase-runner.js";

const request = workerData as PhaseRequest;
// A request sent in parts: each part's lists join the context's lists of
// the same names, in the order they arrive.
const arrived = request.parts
  ? new Promise<void>((resolve) => {
      const context = request.context as unknown as Record<string, unknown[]>;
      parentPort!.on("message", (message: PartMessage) => {
        if (message.kind === "end") return resolve();
        for (const [name, items] of Object.entries(message.part)) {
          const list = (context[name] ??= []);
          for (const item of items) list.push(item);
        }
      });
    })
  : undefined;
await prepareDependencyParser();
await arrived;
const send = (message: PhaseMessage) => parentPort!.postMessage(message);
try {
  const result =
    request.phase === "analyze"
      ? rustPhases.analyze(request.context)
      : request.phase === "analyzeScoped"
        ? rustPhases.analyzeScoped(request.context)
        : rustPhases.resolve(request.context);
  send({ kind: "done", result });
} catch (error) {
  send({
    kind: "error",
    message: error instanceof Error ? error.message : String(error),
  });
}
