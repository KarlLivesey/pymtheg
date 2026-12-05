// SPDX-License-Identifier: MIT
// The thread of a resident Rust analysis worker (resident.ts): it keeps every
// input record it has been sent, decoded, and runs one analysis phase per
// request over them, updated with the request's changed and removed paths.
import "../../../shared/quiet-warnings.js";
import { parentPort } from "node:worker_threads";
import { rustPhases } from "./index-phases.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import type { GraphFile } from "../../types.js";
import type { ResidentRequest, ResidentReply } from "./resident.js";

await prepareDependencyParser();
type Rec = Pick<GraphFile, "path" | "module" | "result">;
const records = new Map<string, Rec>();
const send = (reply: ResidentReply) => parentPort!.postMessage(reply);
parentPort!.on("message", (request: ResidentRequest) => {
  try {
    for (const path of request.removed) records.delete(path);
    for (const { path, module, result } of request.facts)
      records.set(path, {
        path,
        module,
        result: JSON.parse(result) as GraphFile["result"],
      });
    const files = [...records.values()];
    const result =
      request.phase === "analyze"
        ? rustPhases.analyze({ ...request.context, files })
        : rustPhases.analyzeScoped({ ...request.context, files });
    send({ id: request.id, kind: "done", result });
  } catch (error) {
    send({
      id: request.id,
      kind: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
});
