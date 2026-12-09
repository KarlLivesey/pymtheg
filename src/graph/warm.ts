// SPDX-License-Identifier: MIT
// An idle session's warm-up: each module that offers `warm` prepares, from
// the completed index as the store holds it, what its next analysis would
// otherwise build first, kept by the session as a completed run keeps it.
// It reads the store and writes nothing.
import { createDependencyInputs } from "./dependency-inputs.js";
import { ownsContext } from "./indexer-common.js";
import type { LanguageRegistry } from "./registry.js";
import {
  abandonRun,
  beginSessionRun,
  completeRun,
  confirmRun,
  runKept,
  type IndexSession,
  type SessionScope,
} from "./session.js";
import type { GraphStorage } from "./types.js";

export interface WarmInput {
  session: IndexSession;
  /** The session scope an index run of this project begins with. */
  scope: SessionScope;
  /** The store's completion record: the index the warm-up reads. */
  completion: string;
  registry: LanguageRegistry;
  store: GraphStorage;
  root: string;
  /** Each captured path, the module that claims it, and why it is not read. */
  claims: readonly {
    path: string;
    module: string | null;
    reason: string | null;
  }[];
  signal: AbortSignal;
}

/**
 * Warms each module that offers it, when the session keeps nothing (a
 * session that keeps something has had a run since its start or its last
 * drop). Stopped by `signal`, it keeps nothing of the warm-up; the session
 * held nothing to lose.
 */
export async function warmModules(input: WarmInput): Promise<void> {
  const { session, registry, store, root, signal } = input;
  const modules = registry.modules.filter((module) => module.warm);
  if (!modules.length || session.kept.size) return;
  const run = beginSessionRun(session, input.scope);
  try {
    confirmRun(run, input.completion);
    const stored = await store.contexts();
    const contexts = stored.filter((file) => !file.dependency);
    for (const module of modules) {
      signal.throwIfAborted();
      const owned = contexts.filter((file) => ownsContext(module, file));
      // A context the last index could not capture fails its analysis.
      if (owned.some((file) => file.status === "failed")) continue;
      const claimed = input.claims
        .filter((file) => file.module === module.id && !file.reason)
        .map((file) => file.path);
      if (!claimed.length) continue;
      const files = store.lightFilesAt
        ? await store.lightFilesAt(claimed)
        : store.filesAt
          ? await store.filesAt(claimed)
          : (await store.files()).filter((file) => file.module === module.id);
      const dependencies = stored.filter(
        (file) => file.dependency?.module === module.id,
      );
      await module.warm!({
        projectId: store.projectId,
        root,
        signal,
        files,
        contextFiles: owned,
        ...(module.dependencyInputs
          ? {
              dependencyInputs: createDependencyInputs(
                root,
                module.id,
                dependencies,
              ),
            }
          : {}),
        kept: runKept(run, module.id, module.version),
      });
    }
    signal.throwIfAborted();
    completeRun(run, input.completion);
  } finally {
    // Stopped or failed: nothing it set is kept (no-op once complete).
    abandonRun(run);
  }
}
