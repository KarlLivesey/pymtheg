// SPDX-License-Identifier: MIT
// A parse-pool.ts worker: parses each file it is sent with the module's
// parse function and replies with its outcome, in the order sent.
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import type {
  ParseReply,
  ParseRequest,
  ParseWorkerData,
} from "./parse-pool.js";
import type { ParseResult, SourceInput } from "./types.js";

const { entry, name } = workerData as ParseWorkerData;
const parse = (
  (await import(entry)) as Record<
    string,
    (source: SourceInput) => ParseResult | Promise<ParseResult>
  >
)[name]!;
// One file at a time, in arrival order: the parse may keep state between
// its awaits (a module-level parser), as it does in the indexer's thread.
let queue = Promise.resolve();
parentPort!.on("message", ({ id, path, text }: ParseRequest) => {
  queue = queue.then(async () => {
    let reply: ParseReply;
    try {
      reply = { id, result: await parse({ path, text }) };
    } catch (error) {
      reply = {
        id,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    parentPort!.postMessage(reply);
  });
});
