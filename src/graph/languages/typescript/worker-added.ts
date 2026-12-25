// SPDX-License-Identifier: MIT
// What a worker process found out beside its results, for the process that
// started it: syntax failures, the installed files it read or looked for, and
// a library file it did not find. Sent with each result, so a worker that
// ends loses only what it was on.
import {
  mergeDependencyInputs,
  type DependencyInputs,
  type UsedInput,
} from "../../dependency-inputs.js";
import type { ContextFile } from "../../types.js";
import type { ProjectModel } from "./project.js";
import {
  missingLibrary,
  noteMissingLibrary,
  type MissingLibrary,
} from "./project-paths.js";
import type { SyntaxFailure } from "./project-syntax.js";

/** Entries a worker has added to its syntax failures, and added to or
 * changed in its dependency inputs, since it last sent them, whether it
 * refreshed them, and a library file it did not find. */
export interface Added {
  readonly syntaxFailures: [string, unknown][];
  readonly used: [string, unknown][];
  readonly entries: [string, unknown][];
  readonly refreshed: boolean;
  readonly missingLibrary: MissingLibrary | undefined;
}

/** In a worker: gives what was added since it was last asked. */
export function addedSince(
  model: ProjectModel,
  dependencies: DependencyInputs | undefined,
): () => Added {
  /** How many syntax failures were sent already (each is set once). */
  let failuresSent = 0;
  const newFailures = () => {
    const added: [string, unknown][] = [];
    if (model.syntaxFailures.size === failuresSent) return added;
    let at = 0;
    for (const entry of model.syntaxFailures)
      if (at++ >= failuresSent) added.push(entry);
    failuresSent = model.syntaxFailures.size;
    return added;
  };
  /** The current values of the keys of `map` in `keys`, which it empties. */
  const taken = <V>(map: ReadonlyMap<string, V>, keys: Set<string>) => {
    const values = [...keys].map((key): [string, V] => [key, map.get(key)!]);
    keys.clear();
    return values;
  };
  return () => ({
    syntaxFailures: newFailures(),
    used: dependencies
      ? taken(dependencies.used, dependencies.changed!.used)
      : [],
    entries: dependencies
      ? taken(dependencies.entries, dependencies.changed!.entries)
      : [],
    refreshed: dependencies?.refreshed ?? false,
    missingLibrary: missingLibrary(),
  });
}

/** In the process that started it: takes over what a worker added. */
export function takeAdded(
  model: ProjectModel,
  dependencies: DependencyInputs | undefined,
  added: Added,
): void {
  for (const [path, failure] of added.syntaxFailures)
    if (!model.syntaxFailures.has(path))
      model.syntaxFailures.set(path, failure as SyntaxFailure);
  noteMissingLibrary(added.missingLibrary);
  if (!dependencies) return;
  // Every installed path a worker probed is an input of the run.
  mergeDependencyInputs(
    dependencies,
    added.entries as [string, ContextFile][],
    added.used as [string, UsedInput][],
  );
  if (added.refreshed) dependencies.refreshed = true;
}
