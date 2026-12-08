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
import type { FactsSince, GraphStorage, LanguageModule } from "./types.js";
import { randomUUID } from "node:crypto";

export interface KeptAccess {
  /** The module's kept state, asked of the session once per run. */
  kept: (module: LanguageModule) => KeptState | undefined;
  /** The module's kept inputs, when it and the store support them. */
  keptInput: (module: LanguageModule) => KeptInputs | undefined;
  keptInputs: ReadonlyMap<string, KeptInputs>;
  /**
   * A module's facts read, for a session that may keep its program: what
   * changed since the last completed run's read, `held` paths included.
   */
  factsSince: (
    module: LanguageModule,
    held: ReadonlySet<string>,
  ) => FactsSince | undefined;
  /** This run's facts reads, by module id: the token and the store's mark. */
  factsReads: ReadonlyMap<string, { token: string; mark: number }>;
}

/** The name and key a module's facts ledger is kept under. */
const FACTS_LEDGER = "core:facts";
const factsLedgerKey = (id: string, version: string) =>
  JSON.stringify(["facts", id, version]);
/** A completed run's facts read: its token and the paths written after it. */
interface FactsLedger {
  readonly token: string;
  readonly stale: ReadonlySet<string>;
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
  // A module that may keep its program learns which facts changed since
  // the read of the session's last completed run: the paths written after
  // that read (kept at its end), and those written since this run began,
  // before this read. C-45's confirm rules cover any other writer.
  const factsReads = new Map<string, { token: string; mark: number }>();
  const factsSince = (
    module: LanguageModule,
    held: ReadonlySet<string>,
  ): FactsSince | undefined => {
    const state = kept(module);
    if (
      state?.programBytes === undefined ||
      runMark === undefined ||
      !store.pathsWrittenSince
    )
      return undefined;
    const previous = state.get(
      FACTS_LEDGER,
      factsLedgerKey(module.id, module.version),
    ) as FactsLedger | undefined;
    const read = { token: randomUUID(), mark: store.writeMark!() };
    factsReads.set(module.id, read);
    return {
      token: read.token,
      previous: previous?.token,
      changed: new Set([
        ...(previous?.stale ?? []),
        ...store.pathsWrittenSince(runMark),
        ...held,
      ]),
    };
  };
  return { kept, keptInput, keptInputs, factsSince, factsReads };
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
  for (const module of registry.modules) {
    const read = access.factsReads.get(module.id);
    if (!read) continue;
    const ledger: FactsLedger = {
      token: read.token,
      stale: store.pathsWrittenSince!(read.mark),
    };
    access
      .kept(module)!
      .set(FACTS_LEDGER, factsLedgerKey(module.id, module.version), ledger);
  }
}
