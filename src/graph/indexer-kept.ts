// SPDX-License-Identifier: MIT
// C-45/C-55: each module's kept session state and kept inputs for one run.
import type { IndexOptions } from "./indexer.js";
import {
  KEPT_INPUT,
  keptInputKey,
  startKeptInputs,
  keptResult,
  type KeptInput,
  type KeptInputs,
} from "./kept-input.js";
import type { LanguageRegistry } from "./registry.js";
import type { KeptState } from "./session.js";
import type { GraphStorage, LanguageModule } from "./types.js";

export interface KeptAccess {
  /** The module's kept state, asked of the session once per run. */
  kept: (module: LanguageModule) => KeptState | undefined;
  /** The module's kept inputs, when it and the store support them. */
  keptInput: (module: LanguageModule) => KeptInputs | undefined;
  keptInputs: ReadonlyMap<string, KeptInputs>;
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
      inputs = startKeptInputs(
        previous,
        () => store.pathsWrittenSince!(runMark),
        options.keptInputBytes,
      );
      keptInputs.set(module.id, inputs);
    }
    return inputs;
  };
  return { kept, keptInput, keptInputs };
}

/** C-55: what each module's inputs are now, kept if the run completes. */
export function keepInputs(
  registry: LanguageRegistry,
  store: GraphStorage,
  access: KeptAccess,
): void {
  for (const module of registry.modules) {
    const inputs = access.keptInputs.get(module.id);
    if (!inputs) continue;
    const value = keptResult(inputs, (mark) => store.pathsWrittenSince!(mark));
    if (value)
      access
        .kept(module)!
        .set(KEPT_INPUT, keptInputKey(module.id, module.version), value);
  }
}
