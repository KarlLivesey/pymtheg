// SPDX-License-Identifier: MIT
/**
 * A parse-pool worker (parse-pool.ts): loads the production module named in
 * its data, as discovery does, and answers each batch of files with their
 * parse outcomes, in order.
 */
import { parentPort, workerData } from "node:worker_threads";
import { discoverLanguages } from "./registry.js";
import type { LanguageModule, SourceInput } from "./types.js";
import type { ParseOutcome } from "./parse-pool.js";

const { moduleId } = workerData as { moduleId: string };
let module: Promise<LanguageModule> | undefined;
const load = () =>
  (module ??= discoverLanguages().then((registry) => {
    const found = registry.modules.find((item) => item.id === moduleId);
    if (!found?.parse) throw Error(`No parsing module ${moduleId}`);
    return found;
  }));

parentPort!.on("message", (batch: SourceInput[]) => {
  void (async () => {
    const { parse } = await load();
    const outcomes: ParseOutcome[] = [];
    for (const file of batch)
      try {
        outcomes.push({ result: await parse!(file) });
      } catch (error) {
        outcomes.push({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    parentPort!.postMessage(outcomes);
  })();
});
