// SPDX-License-Identifier: MIT
// A parse-pool.ts worker, a thread or a process: calls the module's function
// on each file it is sent and replies with its outcome, in the order sent.
import "../shared/quiet-warnings.js";
import "./optimize-later.js";
import { parentPort, workerData } from "node:worker_threads";
import type {
  ParseReply,
  ParseRequest,
  ParseWorkerData,
} from "./parse-pool.js";
import type { SourceInput } from "./types.js";

const { entry, name } = parentPort
  ? (workerData as ParseWorkerData)
  : { entry: process.argv[2]!, name: process.argv[3]! };
const reply = (message: ParseReply) =>
  parentPort ? parentPort.postMessage(message) : process.send!(message);
const loaded = import(entry) as Promise<
  Record<string, (source: SourceInput) => unknown>
>;
// One file at a time, in arrival order: the parse may keep state between
// its awaits (a module-level parser), as it does in the indexer's thread.
let queue: Promise<unknown> = loaded;
const receive = ({ id, path, text }: ParseRequest) => {
  queue = queue.then(async () => {
    const read = (await loaded)[name]!;
    let outcome;
    try {
      outcome = { result: await read({ path, text }) };
    } catch (error) {
      outcome = {
        error: error instanceof Error ? error.message : String(error),
      };
    }
    reply({ id, ...outcome });
  });
};
if (parentPort) parentPort.on("message", receive);
else {
  process.on("message", receive);
  // The index has gone: so does this worker.
  process.on("disconnect", () => process.exit(0));
}
