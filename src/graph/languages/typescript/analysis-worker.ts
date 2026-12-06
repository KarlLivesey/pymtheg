// SPDX-License-Identifier: MIT
// One worker thread of a parallel TypeScript analysis (analysis-parallel.ts).
// It builds the same project model from the same snapshot, takes group
// indexes from a shared counter, analyses each group as the serial loop
// would, and posts what the group delivered, retracted and loaded. The
// coordinator applies those in group order.
import "../../../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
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
import { releaseLibraryFiles } from "./project-paths.js";

/** What the coordinator hands each worker. */
export interface WorkerInput {
  readonly files: GraphFile[];
  readonly contexts: ContextFile[];
  /** The project root of the installed declarations, if the run reads them. */
  readonly root: string | undefined;
  /** Shared: the next group index to take. */
  readonly counter: SharedArrayBuffer;
  /** The coordinator's renames of these files, so no worker renames again. */
  readonly renamed: ProjectRenames;
}

/** One event of a group, in the order the serial loop would see it. */
export type GroupEvent =
  | { readonly deliver: [string, ParseResult] }
  | { readonly retract: [string, string] };

export type WorkerMessage =
  | {
      readonly kind: "group";
      readonly index: number;
      readonly name: string;
      readonly events: GroupEvent[];
      readonly loaded: string[] | undefined;
      readonly asked: string[] | undefined;
    }
  | {
      readonly kind: "done";
      readonly syntaxFailures: [string, unknown][];
      readonly used: [string, unknown][];
      readonly entries: [string, unknown][];
      readonly refreshed: boolean;
    };

const input = workerData as WorkerInput;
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
const counter = new Int32Array(input.counter);
for (;;) {
  const index = Atomics.add(counter, 0, 1);
  if (index >= model.groups.length) break;
  const group = model.groups[index]!;
  events = [];
  analyzeGroup(run, group);
  const message: WorkerMessage = {
    kind: "group",
    index,
    name: groupName(group),
    events,
    loaded: loadedBy.has(group) ? [...loadedBy.get(group)!] : undefined,
    asked: askedBy.has(group) ? [...askedBy.get(group)!] : undefined,
  };
  loadedBy.delete(group);
  askedBy.delete(group);
  parentPort!.postMessage(message);
}
releaseLibraryFiles();
parentPort!.postMessage({
  kind: "done",
  syntaxFailures: [...model.syntaxFailures],
  used: dependencies ? [...dependencies.used] : [],
  entries: dependencies ? [...dependencies.entries] : [],
  refreshed: dependencies?.refreshed ?? false,
} satisfies WorkerMessage);
