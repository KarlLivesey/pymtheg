// SPDX-License-Identifier: MIT
// One child process of a parallel TypeScript analysis (analysis-parallel.ts,
// started by analysis-children.ts). It builds the same project model from
// the same snapshot, analyses each group the coordinator hands it as the
// serial loop would, and sends what the group delivered, retracted and
// loaded, with what it added to the failures and dependency inputs. The
// coordinator applies those in group order. It ends when told to stop, or
// when the coordinator goes (its channel closes).
import "../../../shared/quiet-warnings.js";
import { connect } from "node:net";
import { createDependencyInputs } from "../../dependency-inputs.js";
import type { ContextFile, GraphFile, ParseResult } from "../../types.js";
import { groupName } from "./analysis-common.js";
import { analyzeGroup, type GroupRun } from "./analysis-group.js";
import { libraryReader } from "./library.js";
import {
  projectModel,
  type ProjectGroup,
  type ProjectRenames,
} from "./project.js";

/** What the coordinator hands each worker, first. */
export interface WorkerInput {
  readonly files: GraphFile[];
  readonly contexts: ContextFile[];
  /** The project root of the installed declarations, if the run reads them. */
  readonly root: string | undefined;
  /** The coordinator's renames of these files, so no worker renames again. */
  readonly renamed: ProjectRenames;
  /** Tests only: the group that runs out of memory in this (capped) worker,
   * so the retry is shown without a large project. */
  readonly outOfMemoryGroup?: string;
  /** Tests only: the group this worker never answers, having said its pid
   * on `socket`, so a cancel is shown to end it. */
  readonly hang?: { readonly group: string; readonly socket: string };
}

/** What the coordinator sends: the input, then a group at a time, then
 * stop. */
export type CoordinatorMessage =
  | { readonly kind: "input"; readonly input: WorkerInput }
  | { readonly kind: "group"; readonly index: number }
  | { readonly kind: "stop" };

/** Entries a worker has added to its syntax failures and dependency
 * inputs since it last sent them, and whether it refreshed them. */
interface Added {
  readonly syntaxFailures: [string, unknown][];
  readonly used: [string, unknown][];
  readonly entries: [string, unknown][];
  readonly refreshed: boolean;
}

/** One event of a group, in the order the serial loop would see it. */
export type GroupEvent =
  | { readonly deliver: [string, ParseResult] }
  | { readonly retract: [string, string] };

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
      /** What the group added: sent with it, so a worker that ends loses
       * only the group it was on. */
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
  const model = projectModel(
    input.files,
    input.contexts,
    dependencies,
    undefined,
    input.renamed,
  );
  const byPath = new Map(input.files.map((file) => [file.path, file]));
  const loadedBy = new Map<ProjectGroup, Set<string>>();
  const askedBy = new Map<ProjectGroup, ReadonlySet<string>>();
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
  };
  /** The heap this worker holds now: its isolate's heap and external memory. */
  const heapNow = () => {
    const memory = process.memoryUsage();
    return memory.heapTotal + memory.external;
  };
  /** How many entries of each map were sent already (they only grow). */
  const sent = { syntaxFailures: 0, used: 0, entries: 0 };
  const since = <V>(map: ReadonlyMap<string, V>, key: keyof typeof sent) => {
    const added: [string, V][] = [];
    if (map.size !== sent[key]) {
      let at = 0;
      for (const entry of map) if (at++ >= sent[key]) added.push(entry);
      sent[key] = map.size;
    }
    return added;
  };
  const added = (): Added => ({
    syntaxFailures: since(model.syntaxFailures, "syntaxFailures"),
    used: dependencies ? since(dependencies.used, "used") : [],
    entries: dependencies ? since(dependencies.entries, "entries") : [],
    refreshed: dependencies?.refreshed ?? false,
  });
  let largest = heapNow();
  process.on("message", (message: CoordinatorMessage) => {
    if (message.kind === "stop") {
      send({ kind: "done", added: added() }, () => process.disconnect());
      return;
    }
    if (message.kind !== "group") return;
    const index = message.index;
    const group = model.groups[index]!;
    events = [];
    if (groupName(group) === input.hang?.group) {
      // Says its pid, then stays busy as a long group would, so it cannot
      // see its channel close: only a kill ends it.
      const socket = connect(input.hang.socket, () =>
        socket.write(String(process.pid), () => {
          for (;;);
        }),
      );
      return;
    }
    if (groupName(group) === input.outOfMemoryGroup) exhaust();
    analyzeGroup(run, group);
    largest = Math.max(largest, heapNow());
    send({
      kind: "group",
      heap: largest,
      rss: process.memoryUsage().rss,
      index,
      name: groupName(group),
      events,
      loaded: loadedBy.has(group) ? [...loadedBy.get(group)!] : undefined,
      asked: askedBy.has(group) ? [...askedBy.get(group)!] : undefined,
      added: added(),
    });
    loadedBy.delete(group);
    askedBy.delete(group);
  });
  send({ kind: "ready", heap: largest, rss: process.memoryUsage().rss });
}

/** Tests only (`outOfMemoryGroup`): holds ever more memory until the heap
 * limit ends this worker. */
function exhaust(): never {
  const held: number[][] = [];
  for (;;) held.push(new Array<number>(1 << 20).fill(held.length));
}
