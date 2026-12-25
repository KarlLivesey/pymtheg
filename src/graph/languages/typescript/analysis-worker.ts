// SPDX-License-Identifier: MIT
// One child process of a parallel TypeScript analysis (analysis-parallel.ts,
// started by child-worker.ts). It builds the same project model from
// the same snapshot, analyses each group the coordinator hands it as the
// serial loop would, and sends what the group delivered, retracted and
// loaded, with what it added to the failures and dependency inputs. The
// coordinator applies those in group order. It ends when told to stop, or
// when the coordinator goes (its channel closes).
import "../../../shared/quiet-warnings.js";
import "../../optimize-later.js";
import { connect } from "node:net";
import { createDependencyInputs } from "../../dependency-inputs.js";
import type { ReachingNames } from "./assumption-reach.js";
import type { ContextFile, GraphFile } from "../../types.js";
import { groupName } from "./analysis-common.js";
import { analyzeProjects, type GroupRun } from "./analysis-group.js";
import type { GroupEvent } from "./analysis-order.js";
import { libraryReader } from "./library.js";
import { projectModel, type ModelShare, type ProjectGroup } from "./project.js";
import type { SyntaxFailure } from "./project-syntax.js";
import {
  programComparison,
  type ComparedEdit,
  type Comparison,
} from "./scoped-compare.js";
import { addedSince, type Added } from "./worker-added.js";

/** What the coordinator hands each worker, first. */
export interface WorkerInput {
  readonly files: GraphFile[];
  readonly contexts: ContextFile[];
  /** The project root of the installed declarations, if the run reads them. */
  readonly root: string | undefined;
  /** What the coordinator's model of these files worked out from their
   * texts, so no worker reads them all again. */
  readonly shared: ModelShare;
  /** Tests only: the group that runs out of memory in this (capped) worker,
   * so the retry is shown without a large project. */
  readonly outOfMemoryGroup?: string;
  /** Tests only: the group this worker never answers, having said its pid
   * on `socket`, so a cancel is shown to end it. */
  readonly hang?: { readonly group: string; readonly socket: string };
  /** Tests only: the group on which this worker is killed. */
  readonly crashGroup?: string;
  /** Tests only: the group on whose comparison this worker is killed, or
   * never ends. */
  readonly comparison?: { readonly group: string; readonly ends: boolean };
}

/** What the coordinator sends: the input, then the groups to analyse
 * together, or whose programs to compare for an edit, then stop. */
export type CoordinatorMessage =
  | { readonly kind: "input"; readonly input: WorkerInput }
  | { readonly kind: "groups"; readonly indexes: readonly number[] }
  | {
      readonly kind: "edit";
      readonly edit: ComparedEdit;
      /** The files known not to parse, which programs load as absent. */
      readonly syntaxFailures: [string, SyntaxFailure][];
      readonly parseFailures: [string, string][];
    }
  | { readonly kind: "compare"; readonly index: number }
  | { readonly kind: "stop" };

export type WorkerMessage =
  | {
      /** The model is built: the heap it holds before any program. */
      readonly kind: "ready";
      readonly heap: number;
      readonly rss: number;
    }
  | {
      readonly kind: "group";
      /** This worker's largest heap so far (see `heapNow`). */
      readonly heap: number;
      /** This process's memory now. */
      readonly rss: number;
      readonly index: number;
      readonly name: string;
      readonly events: GroupEvent[];
      readonly loaded: string[] | undefined;
      readonly asked: string[] | undefined;
      readonly names: ReachingNames | undefined;
      /** What the group added: sent with it, so a worker that ends loses
       * only the group it was on. */
      readonly added: Added;
    }
  | {
      readonly kind: "compared";
      readonly index: number;
      readonly comparison: Comparison;
      /** The files that could not be parsed in this worker so far, and why. */
      readonly failed: [string, string][];
      readonly added: Added;
    }
  | { readonly kind: "done"; readonly added: Added };

const send = (message: WorkerMessage, then: () => void = () => {}) =>
  process.send!(message, then);
// The coordinator has gone: so does this worker.
process.on("disconnect", () => process.exit(0));
process.once("message", (message: CoordinatorMessage) => {
  if (message.kind === "input") serve(message.input);
});

function serve(input: WorkerInput): void {
  const dependencies =
    input.root === undefined
      ? undefined
      : createDependencyInputs(input.root, "typescript");
  if (dependencies)
    dependencies.changed = { entries: new Set(), used: new Set() };
  const model = projectModel(
    input.files,
    input.contexts,
    dependencies,
    undefined,
    input.shared,
  );
  const byPath = new Map(input.files.map((file) => [file.path, file]));
  const loadedBy = new Map<ProjectGroup, Set<string>>();
  const askedBy = new Map<ProjectGroup, ReadonlySet<string>>();
  const namedBy = new Map<ProjectGroup, ReachingNames>();
  let events: GroupEvent[] = [];
  const run: GroupRun = {
    model,
    scope: undefined,
    hooks: {},
    quiet: () => false,
    captured: new Set(byPath.keys()),
    byPath,
    libraries: libraryReader(
      model.manifests,
      input.files,
      model.workspaceRoots,
      model.workspaceBoundaries,
      model.workspaceCatalogs,
      dependencies,
    ),
    deliver: (path, result) => events.push({ deliver: [path, result] }),
    retract: (path, message) => events.push({ retract: [path, message] }),
    loadedBy,
    askedBy,
    namedBy,
  };
  /** The heap this worker holds now: its isolate's heap and external memory. */
  const heapNow = () => {
    const memory = process.memoryUsage();
    return memory.heapTotal + memory.external;
  };
  const added = addedSince(model, dependencies);
  let largest = heapNow();
  let compare: ReturnType<typeof programComparison> | undefined;
  /** Groups to compare; the first is being compared. */
  const toCompare: number[] = [];
  const compareNext = () => {
    const index = toCompare[0];
    if (index === undefined) return;
    const group = model.groups[index]!;
    if (groupName(group) === input.comparison?.group) {
      if (input.comparison.ends) process.kill(process.pid, "SIGKILL");
      else for (;;);
    }
    send(
      {
        kind: "compared",
        index,
        comparison: compare!(group),
        failed: [...model.parseFailures],
        added: added(),
      },
      // The next once this one is written: it would wait here otherwise.
      () => {
        toCompare.shift();
        compareNext();
      },
    );
  };
  process.on("message", (message: CoordinatorMessage) => {
    if (message.kind === "stop") {
      send({ kind: "done", added: added() }, () => process.disconnect());
      return;
    }
    if (message.kind === "edit") {
      for (const [path, failure] of message.syntaxFailures)
        model.syntaxFailures.set(path, failure);
      for (const [path, cause] of message.parseFailures)
        model.parseFailures.set(path, cause);
      compare = programComparison(model, message.edit);
    }
    if (message.kind === "compare" && toCompare.push(message.index) === 1)
      compareNext();
    if (message.kind !== "groups") return;
    const groups = message.indexes.map((index) => model.groups[index]!);
    const has = (name: string | undefined) =>
      groups.some((group) => groupName(group) === name);
    events = [];
    if (has(input.hang?.group)) {
      // Says its pid, then stays busy as a long group would, so it cannot
      // see its channel close: only a kill ends it.
      const socket = connect(input.hang!.socket, () =>
        socket.write(String(process.pid), () => {
          for (;;);
        }),
      );
      return;
    }
    if (has(input.outOfMemoryGroup)) exhaust();
    if (has(input.crashGroup)) process.kill(process.pid, "SIGKILL");
    analyzeProjects(run, groups, (group) => {
      largest = Math.max(largest, heapNow());
      send({
        kind: "group",
        heap: largest,
        rss: process.memoryUsage().rss,
        index: message.indexes[groups.indexOf(group)]!,
        name: groupName(group),
        events,
        loaded: loadedBy.has(group) ? [...loadedBy.get(group)!] : undefined,
        asked: askedBy.has(group) ? [...askedBy.get(group)!] : undefined,
        names: namedBy.get(group),
        added: added(),
      });
      events = [];
      loadedBy.delete(group);
      askedBy.delete(group);
      namedBy.delete(group);
    });
  });
  send({ kind: "ready", heap: largest, rss: process.memoryUsage().rss });
}

/** Tests only (`outOfMemoryGroup`): holds ever more memory until the heap
 * limit ends this worker. */
function exhaust(): never {
  const held: number[][] = [];
  for (;;) held.push(new Array<number>(1 << 20).fill(held.length));
}
