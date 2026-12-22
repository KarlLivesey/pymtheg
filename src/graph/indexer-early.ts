// SPDX-License-Identifier: MIT
// What a project's first index publishes before its long analysis, so that an
// answer meanwhile (marked partial: no index has completed) has the files'
// symbols, source and links from syntax, unresolved (a caller then is a
// possible one, never a definite one). Analysis writes each file again, whole
// (C-53 holds the rest).
import { placeholder } from "./indexer-common.js";
import {
  heldModulePaths,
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

/** Fewer files than this are outlined in this thread. */
const OUTLINE_MANY_FILES = 64;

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
): Promise<void> {
  const publish = async (
    file: GraphFile,
    status: GraphFile["result"]["status"],
    { symbols, links }: Outline,
  ) => {
    const { diagnostics, data } = file.result;
    await store.replaceFile({
      ...file,
      result: {
        status,
        diagnostics,
        ...(data !== undefined ? { data } : {}),
        symbols,
        links,
      },
    });
  };
  for (const module of modules)
    if (module.outline)
      for await (const [file, outline] of outlined(staging, module, signal))
        await publish(file, "partial", outline);
    else
      for (const file of heldRecords(staging, { only: module.id }))
        if (file.result.status !== "failed")
          await publish(file, file.result.status, file.result);
}

/**
 * The staged files of `module` that have an outline, with it, in staging
 * order. Many are outlined in workers where the module offers that, read
 * from the stage as the workers take them. An outline that fails is left
 * out, as is every later one when the workers fail: it only answers early,
 * and analysis reports what is wrong with a file.
 */
async function* outlined(
  staging: ParseStaging,
  module: LanguageModule,
  signal: AbortSignal | undefined,
): AsyncGenerator<[GraphFile, Outline]> {
  /** Files handed to the workers whose outlines have not come back. */
  const waiting: GraphFile[] = [];
  function* awaiting(): Generator<GraphFile> {
    for (const file of heldRecords(staging, { only: module.id }))
      if (placeholder(file.result)) yield file;
  }
  function* sources(): Generator<SourceInput> {
    for (const file of awaiting()) {
      waiting.push(file);
      yield file;
    }
  }
  const files = heldModulePaths(staging, module.id).length;
  const outcomes =
    files < OUTLINE_MANY_FILES
      ? undefined
      : module
          .outlineMany?.(sources(), files, signal)
          ?.[Symbol.asyncIterator]();
  if (!outcomes) {
    for (const file of awaiting()) {
      const outline = await stage(`outline.${module.id}`, () =>
        module.outline!(file),
      ).catch(() => undefined);
      if (outline) yield [file, outline];
    }
    return;
  }
  try {
    for (;;) {
      const next = await stage(`outline.${module.id}`, () =>
        outcomes.next(),
      ).catch((error: unknown) => {
        if (signal?.aborted) throw error;
        count(`outline.${module.id}.workerFailures`);
      });
      if (!next || next.done) return;
      count(`outline.${module.id}.inWorkers`);
      const file = waiting.shift()!;
      if ("result" in next.value && next.value.result)
        yield [file, next.value.result];
    }
  } finally {
    await outcomes.return?.();
  }
}
