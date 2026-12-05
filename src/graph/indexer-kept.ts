// SPDX-License-Identifier: MIT
// C-45/C-55: each module's kept session state and kept inputs for one run.
import type { IndexOptions } from "./indexer.js";
import {
  KEPT_INPUT,
  KeptInputs,
  keptInputKey,
  type KeptInput,
} from "./kept-input.js";
import type { LanguageRegistry } from "./registry.js";
import type { KeptState } from "./session.js";
import type { GraphStorage, LanguageModule } from "./types.js";

/** The name and key under which a module's analysis-read writes are kept. */
const WRITTEN = "core:written";
const writtenKey = (id: string, version: string) =>
  JSON.stringify(["written", id, version]);

export interface KeptAccess {
  /** The module's kept state, asked of the session once per run. */
  kept: (module: LanguageModule) => KeptState | undefined;
  /** The module's kept inputs, when it and the store support them. */
  keptInput: (module: LanguageModule) => KeptInputs | undefined;
  keptInputs: ReadonlyMap<string, KeptInputs>;
  /**
   * Marks that the module's analysis reads its input now, and returns the
   * paths that may differ from what its read in the session's last
   * completed run returned (`held` are this run's own new records).
   * Undefined when nothing is known.
   */
  analysisRead: (
    module: LanguageModule,
    held: ReadonlySet<string>,
  ) => ReadonlySet<string> | undefined;
  /** Each module's store write mark at its analysis read. */
  readMarks: ReadonlyMap<string, number>;
}

export function keptAccess(
  store: GraphStorage,
  options: IndexOptions,
): KeptAccess {
  const keptFor = new Map<string, KeptState | undefined>();
  const kept = (module: LanguageModule): KeptState | undefined => {
    if (!options.kept) return undefined;
    if (!keptFor.has(module.id)) keptFor.set(module.id, options.kept(module));
    return keptFor.get(module.id);
  };
  // C-55: a module that opts in has its decoded inputs kept by the session;
  // this run re-reads only what the store wrote since they were read.
  const runMark = store.writeMark?.();
  const keptInputs = new Map<string, KeptInputs>();
  const keptInput = (module: LanguageModule): KeptInputs | undefined => {
    const state = kept(module);
    if (
      !module.keepsInput ||
      !state ||
      runMark === undefined ||
      !store.pathsWrittenSince ||
      !store.symbolsOfFiles ||
      !store.filesAt ||
      !store.fileSummaries ||
      !store.resolutionFiles
    )
      return undefined;
    let inputs = keptInputs.get(module.id);
    if (!inputs) {
      const previous = state.get(
        KEPT_INPUT,
        keptInputKey(module.id, module.version),
      ) as KeptInput | undefined;
      inputs = new KeptInputs(
        previous,
        () => store.pathsWrittenSince!(runMark),
        options.keptInputBytes,
      );
      keptInputs.set(module.id, inputs);
    }
    return inputs;
  };
  const readMarks = new Map<string, number>();
  const analysisRead = (
    module: LanguageModule,
    held: ReadonlySet<string>,
  ): ReadonlySet<string> | undefined => {
    const state = kept(module);
    if (!state || runMark === undefined || !store.pathsWrittenSince)
      return undefined;
    readMarks.set(module.id, store.writeMark!());
    const previous = state.get(
      WRITTEN,
      writtenKey(module.id, module.version),
    ) as readonly string[] | undefined;
    if (!previous) return undefined;
    return new Set([...previous, ...store.pathsWrittenSince(runMark), ...held]);
  };
  return { kept, keptInput, keptInputs, analysisRead, readMarks };
}

/** C-55: what each module's inputs are now, kept if the run completes. */
export function keepInputs(
  registry: LanguageRegistry,
  store: GraphStorage,
  access: KeptAccess,
): void {
  for (const module of registry.modules) {
    // What the store wrote after the module's analysis read, kept for the
    // next run's `changed` (the session drops it if anyone else writes).
    const mark = access.readMarks.get(module.id);
    if (mark !== undefined)
      access
        .kept(module)!
        .set(WRITTEN, writtenKey(module.id, module.version), [
          ...store.pathsWrittenSince!(mark),
        ]);
    const inputs = access.keptInputs.get(module.id);
    if (!inputs) continue;
    const value = inputs.result((mark) => store.pathsWrittenSince!(mark));
    if (value)
      access
        .kept(module)!
        .set(KEPT_INPUT, keptInputKey(module.id, module.version), value);
  }
}
