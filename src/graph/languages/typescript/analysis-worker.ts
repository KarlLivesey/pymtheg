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
import { collectGarbage } from "../../collect-garbage.js";
import { createDependencyInputs } from "../../dependency-inputs.js";
import type { ReachingNames } from "./assumption-reach.js";
import type { ContextFile, GraphFile } from "../../types.js";
import { groupName } from "./analysis-common.js";
import { analyzeProjects, type GroupRun } from "./analysis-group.js";
import type { GroupEvent } from "./analysis-order.js";
import { libraryReader } from "./library.js";
import {
  projectModel,
  type ModelShare,
  type ProjectGroup,
  type ProjectModel,
} from "./project.js";
import type { SyntaxFailure } from "./project-syntax.js";
import {
  compareTogether,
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
      /** Which attempt it is of this worker's: its answers say so. */
      readonly round: number;
      readonly edit: ComparedEdit;
      /** The files known not to parse, which programs load as absent. */
      readonly syntaxFailures: [string, SyntaxFailure][];
      readonly parseFailures: [string, string][];
    }
  /** `index`: which of the comparisons it is. */
  | {
      readonly kind: "compare";
      readonly index: number;
      readonly groups: readonly number[];
    }
  /** An edit was compared, and the analysis follows: as in a new worker, but
   * with the parses there are. It says that it is ready once more. */
  | { readonly kind: "again" }
  | { readonly kind: "stop" };

export type WorkerMessage =
  | {
      /** The model is built: the heap it holds before any program. */
      readonly kind: "ready";
      /** Whether it is the answer to `again`. */
      readonly again: boolean;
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
      readonly round: number;
      readonly index: number;
      readonly comparison: Comparison;
      /** The files that could not be parsed in this worker so far, and why. */
      readonly failed: [string, string][];
      readonly added: Added;
      readonly rss: number;
    }
  | { readonly kind: "done"; readonly added: Added };

const send = (message: WorkerMessage, then: () => void = () => {}) =>
  process.send!(message, then);
// The coordinator has gone: so does this worker.
process.on("disconnect", () => process.exit(0));
process.once("message", (message: CoordinatorMessage) => {
  if (message.kind === "input") serve(message.input);
});

/** What a worker analyses with. A second one begins with the parses of the
 * first, `after`, and with nothing else of it. */
function openRun(
  input: WorkerInput,
  events: GroupEvent[],
  after?: ProjectModel,
) {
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
    undefined,
    after && { after: after.parses },
  );
  const byPath = new Map(input.files.map((file) => [file.path, file]));
  const loadedBy = new Map<ProjectGroup, Set<string>>();
  const askedBy = new Map<ProjectGroup, ReadonlySet<string>>();
  const namedBy = new Map<ProjectGroup, ReachingNames>();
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
  return { model, run, added: addedSince(model, dependencies) };
}

function serve(input: WorkerInput): void {
  /** What the group being analysed has delivered. */
  const events: GroupEvent[] = [];
  let { model, run, added } = openRun(input, events);
  /** The heap this worker holds now: its isolate's heap and external memory. */
  const heapNow = () => {
    const memory = process.memoryUsage();
    return memory.heapTotal + memory.external;
  };
  let largest = heapNow();
  let compare: ReturnType<typeof compareTogether> | undefined;
  let round = 0;
  /** Groups to compare, and whether one is being compared. */
  const toCompare: { index: number; groups: readonly number[] }[] = [];
  let comparing = false;
  const compareNext = () => {
    const next = comparing ? undefined : toCompare.shift();
    if (!next) return;
    comparing = true;
    const groups = next.groups.map((index) => model.groups[index]!);
    if (groups.some((group) => groupName(group) === input.comparison?.group)) {
      if (input.comparison!.ends) process.kill(process.pid, "SIGKILL");
      else for (;;);
    }
    send(
      {
        kind: "compared",
        round,
        index: next.index,
        comparison: compare!(groups),
        failed: [...model.parseFailures],
        added: added(),
        rss: process.memoryUsage().rss,
      },
      // The next once this one is written, and what came meanwhile is read.
      () =>
        setImmediate(() => {
          comparing = false;
          compareNext();
        }),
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
      compare = compareTogether(
        model,
        message.edit,
        programComparison(model, message.edit),
      );
      round = message.round;
      toCompare.length = 0;
    }
    if (message.kind === "compare") {
      toCompare.push(message);
      compareNext();
    }
    if (message.kind === "again") {
      toCompare.length = 0;
      // It holds the model there was.
      compare = undefined;
      ({ model, run, added } = openRun(input, events, model));
      collectGarbage();
      ready(true);
    }
    if (message.kind !== "groups") return;
    const groups = message.indexes.map((index) => model.groups[index]!);
    const has = (name: string | undefined) =>
      groups.some((group) => groupName(group) === name);
    events.length = 0;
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
        events: [...events],
        loaded: run.loadedBy.has(group)
          ? [...run.loadedBy.get(group)!]
          : undefined,
        asked: run.askedBy.has(group)
          ? [...run.askedBy.get(group)!]
          : undefined,
        names: run.namedBy.get(group),
        added: added(),
      });
      events.length = 0;
      run.loadedBy.delete(group);
      run.askedBy.delete(group);
      run.namedBy.delete(group);
    });
  });
  const ready = (again: boolean) =>
    send({
      kind: "ready",
      again,
      heap: heapNow(),
      rss: process.memoryUsage().rss,
    });
  ready(false);
}

/** Tests only (`outOfMemoryGroup`): holds ever more memory until the heap
 * limit ends this worker. */
function exhaust(): never {
  const held: number[][] = [];
  for (;;) held.push(new Array<number>(1 << 20).fill(held.length));
}
