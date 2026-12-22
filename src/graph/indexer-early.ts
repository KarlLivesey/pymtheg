// SPDX-License-Identifier: MIT
// What a project's first index publishes before its long analysis, so that an
// answer meanwhile (marked partial: no index has completed) has the files'
// symbols, source and links from syntax, unresolved (a caller then is a
// possible one, never a definite one). Analysis writes each file again, whole
// (C-53 holds the rest).
import { setImmediate } from "node:timers/promises";
import { placeholder, runStateOf } from "./indexer-common.js";
import {
  heldModuleSize,
  heldRecords,
  type ParseStaging,
} from "./indexer-staging.js";
import type {
  GraphFile,
  GraphStorage,
  LanguageModule,
  Outline,
  SourceInput,
} from "./types.js";
import { count, stage } from "./work.js";

/**
 * Publishes the staged files of `modules`: each file as it was parsed, or,
 * for a module that parses only in its analysis, its outline (its symbols
 * and call sites), partial, with the analysis it awaits named.
 */
export async function publishEarly(
  store: GraphStorage,
  staging: ParseStaging,
  modules: readonly LanguageModule[],
  signal: AbortSignal | undefined,
  /** Each module's values for this run, which its outlines may add to. */
  runStates: Map<string, Map<string, unknown>>,
  /** An analysis runs meanwhile: this thread serves it between files. */
  beside = false,
): Promise<void> {
  const publish = async (
    file: GraphFile,
    status: GraphFile["result"]["status"],
    { symbols, links }: Outline,
  ) => {
    const { diagnostics, data } = file.result;
    await store.replaceFile(
      {
        ...file,
        result: {
          status,
          diagnostics,
          ...(data !== undefined ? { data } : {}),
          symbols,
          links,
        },
      },
      false,
      true,
    );
  };
  for (const module of modules)
    if (module.outline)
      for await (const [file, outline] of outlined(
        staging,
        module,
        signal,
        runStateOf(runStates, module.id),
      ))
        await publish(file, "partial", outline);
    else
      for (const file of heldRecords(staging, { only: module.id })) {
        if (file.result.status !== "failed")
          await publish(file, file.result.status, file.result);
        if (beside) await setImmediate();
      }
}

/**
 * The staged files of `module` that have an outline, with it, in staging
 * order. Many are outlined in workers where the module offers that, read
 * from the stage as the workers take them; the rest in this thread, and so
 * are those not yet handed out when the workers fail. An outline that fails
 * is left out: it only answers early, and analysis reports what is wrong
 * with a file.
 */
async function* outlined(
  staging: ParseStaging,
  module: LanguageModule,
  signal: AbortSignal | undefined,
  runState: Map<string, unknown>,
): AsyncGenerator<[GraphFile, Outline]> {
  const files = heldRecords(staging, { only: module.id });
  /** Files read for the workers whose outcomes have not come back. */
  const waiting: GraphFile[] = [];
  function* sources(): Generator<SourceInput> {
    for (let next = files.next(); !next.done; next = files.next())
      if (placeholder(next.value.result)) {
        waiting.push(next.value);
        yield next.value;
      }
  }
  const outcomes = module
    .outlineMany?.(
      sources(),
      heldModuleSize(staging, module.id),
      signal,
      runState,
    )
    ?.[Symbol.asyncIterator]();
  try {
    while (outcomes) {
      const next = await stage(`outline.${module.id}`, () =>
        outcomes.next(),
      ).catch((error: unknown) => {
        if (signal?.aborted) throw error;
      });
      if (!next || next.done) break;
      count(`outline.${module.id}.inWorkers`);
      const file = waiting.shift()!;
      if ("result" in next.value && next.value.result)
        yield [file, next.value.result];
    }
    for (;;) {
      const file = waiting.shift() ?? (files.next().value as GraphFile | void);
      if (!file) return;
      if (!placeholder(file.result)) continue;
      const outline = await stage(`outline.${module.id}`, () =>
        module.outline!(file),
      ).catch(() => undefined);
      if (outline) yield [file, outline];
    }
  } finally {
    await outcomes?.return?.();
    files.return(undefined);
  }
}
