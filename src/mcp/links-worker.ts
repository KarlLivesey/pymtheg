// SPDX-License-Identifier: MIT
import "../shared/quiet-warnings.js";
import { operationError } from "./operation-errors.js";
import { agentLimits } from "./limits.js";
import { linkActionInputs, linkWriteActions } from "./links-actions.js";
import { parentPort, workerData } from "node:worker_threads";
import * as library from "../architecture/code-links.js";
import { makeLinkView } from "./links-view.js";
import { privateConflictsAt } from "../architecture/code-links-store.js";
import { useChildGroups } from "../backends/child-groups.js";
import { waitForWriteLocks } from "../storage/write-lock.js";
import {
  fixedSource,
  registerSource,
  unregisterSource,
} from "../graph/live-inventory.js";
import type { WorkerInventory } from "./graph-worker.js";
import { relayToServer } from "./links-own-files.js";
import { designCheckHooks } from "../architecture/design-load.js";
/** A link library result and input, as the link view reads them. */
type LinkResult = Parameters<typeof makeLinkView>[1];
type LinkInput = NonNullable<Parameters<typeof makeLinkView>[2]>;
/** One job posted by the server; the worker stays alive for the next one. */
interface LinkWorkerJob {
  action: string;
  input: Record<string, unknown>;
  /** The server's auto-sync inventory, while the tree is watched. */
  inventory?: WorkerInventory;
}
// C-54: every child process a job starts is recorded in this worker's
// registry, so the server can kill it whatever this thread does.
const data = workerData as {
  childGroups: SharedArrayBuffer;
  ownFiles?: SharedArrayBuffer;
};
useChildGroups(data.childGroups);
// A write's design save registers its files with the server's watch, so
// the server does not take them for an edit made elsewhere.
if (data.ownFiles)
  relayToServer((message) => parentPort!.postMessage(message), data.ownFiles);
// A graph write of a link job waits for another writer's lock with no
// deadline. The server cancels a job by terminating this worker, which
// ends the wait at once (it sleeps in Atomics.wait between tries).
const sleep = new Int32Array(new SharedArrayBuffer(4));
waitForWriteLocks({
  check() {},
  pause: (ms) => void Atomics.wait(sleep, 0, 0, ms),
});
const functions = {
  requirement: (
    input: Omit<Parameters<typeof library.createRequirement>[0], "source">,
  ) =>
    library.createRequirement({
      ...input,
      source: "Saved over MCP (requirement_links)",
    }),
  // A batch of pairs, or one record and selector.
  add: (input: Parameters<typeof library.createCodeLink>[0]) =>
    "links" in input
      ? library.createCodeLinks(
          input as unknown as Parameters<typeof library.createCodeLinks>[0],
        )
      : library.createCodeLink(input),
  remove: library.removeCodeLink,
  refresh: library.refreshCodeLink,
  list: library.listCodeLinks,
  check: library.checkCodeLinks,
  requirements_for: library.requirementsFor,
  unlinked: library.unlinkedWork,
  candidates: library.linkCandidates,
  history: library.codeLinkHistory,
  difference: library.codeLinkDifference,
} as const;
const writes = linkWriteActions;
async function run({ action, input, inventory }: LinkWorkerJob) {
  // The job's graph requests take the tree from the server's inventory, as
  // a graph job's do, rather than walking it once per request.
  const source = inventory
    ? fixedSource(inventory.snapshot, inventory.counter)
    : undefined;
  const root = String(input.root);
  if (source) registerSource(root, source);
  const checks = designCheckHooks.checks;
  try {
    parentPort!.postMessage({ kind: "progress", phase: "starting", action });
    const result = await (
      functions[action as keyof typeof functions] as (
        input: LinkInput,
      ) => Promise<LinkResult>
    )(input);
    const view = makeLinkView(action, result, input);
    // A write names paths the shared design and a private source both hold.
    if (writes.has(action)) {
      const conflicts = await privateConflictsAt(String(input.root));
      if (conflicts.length) view.summary.privateConflicts = conflicts;
    }
    // A write has committed by now: a size error must never claim it did
    // not. A read changed nothing; it names what narrows it.
    if (Buffer.byteLength(JSON.stringify(view)) > agentLimits.linkResultBytes) {
      const takes = linkActionInputs[action] ?? [];
      throw Error(
        writes.has(action)
          ? "Result exceeds the retained 8 MiB bound. The change may have committed; inspect list/history before retrying it."
          : `Result exceeds the retained 8 MiB bound; nothing was changed. Ask for less${takes.length ? `: ${action} takes ${takes.join(", ")}` : ""}.`,
      );
    }
    parentPort!.postMessage({
      kind: "result",
      view,
      designChecks: designCheckHooks.checks - checks,
    });
  } catch (error) {
    parentPort!.postMessage({
      kind: "error",
      error: operationError(
        error,
        undefined,
        typeof input.root === "string" ? input.root : undefined,
      ),
    });
  } finally {
    if (source) unregisterSource(root, source);
  }
}
// Jobs arrive one at a time (the server runs one link job per connection).
parentPort!.on("message", (job: LinkWorkerJob) => void run(job));
