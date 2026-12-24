// SPDX-License-Identifier: MIT
// Small result and storage helpers shared by the index phases.
import { matchesPattern } from "./registry.js";
import type {
  ContextFile,
  GraphFile,
  GraphStorage,
  LanguageModule,
  ParseResult,
} from "./types.js";

export const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
export const failure = (detail: string): ParseResult => ({
  status: "failed",
  diagnostics: [{ message: detail }],
  symbols: [],
  links: [],
});
/** The stored result of a file until its module's project analysis answers. */
export const AWAITING_ANALYSIS = "Awaiting project analysis";
/**
 * C-52: whether a result is still that placeholder. A module's analysis must
 * answer each file it was given with a result or a named failure; handing
 * the placeholder back (its stored input, say) is a defect, never a cause.
 */
export const placeholder = (result: ParseResult) =>
  result.status === "failed" &&
  result.failureKind === undefined &&
  result.diagnostics.length === 1 &&
  result.diagnostics[0]!.message === AWAITING_ANALYSIS;

const readsContext = (module: LanguageModule, path: string) =>
  module.contextFiles?.some((pattern) => matchesPattern(path, pattern)) ??
  false;
/** A file only the module's resolver is given (`mentionFiles`). */
export const mentions = (module: LanguageModule, path: string) =>
  module.mentionFiles?.some((pattern) => matchesPattern(path, pattern)) ??
  false;
export const needsContext = (module: LanguageModule, path: string) =>
  readsContext(module, path) || mentions(module, path);

/** A captured context file the module analyses with: by pattern, or
 * followed. */
export const ownsContext = (
  module: LanguageModule,
  file: { path: string; followedBy?: string },
) => readsContext(module, file.path) || file.followedBy === module.id;

/** Whether a path is a clean context file that `module` read: only those
 * state a library's version. */
export function versionSources(
  module: LanguageModule,
  contexts: readonly ContextFile[],
  dependencies: readonly ContextFile[] = [],
): (path: string) => boolean {
  const paths = new Set(
    [
      ...contexts.filter((file) => needsContext(module, file.path)),
      ...dependencies.filter(
        (file) => file.hash && file.path.endsWith("/package.json"),
      ),
    ]
      .filter((file) => file.status === "clean")
      .map((file) => file.path),
  );
  return (path) => paths.has(path);
}

/** A storage read inside a module's error boundary; its error propagates. */
export class StorageRead extends Error {}
export async function read<T>(action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw new StorageRead("Storage read failed", { cause: error });
  }
}
export async function summaries(store: GraphStorage): Promise<
  {
    path: string;
    module: string;
    status: GraphFile["result"]["status"];
    hash?: string;
    version?: string;
  }[]
> {
  return (
    (await store.fileSummaries?.()) ??
    (await store.files()).map((file) => ({
      path: file.path,
      module: file.module,
      status: file.result.status,
    }))
  );
}
/** Stored files at these paths; a store without filesAt is read in full and filtered. */
export async function filesAt(store: GraphStorage, paths: readonly string[]) {
  if (store.filesAt) return await store.filesAt(paths);
  const wanted = new Set(paths);
  return (await store.files()).filter((file) => wanted.has(file.path));
}
export async function parsedLinks(store: GraphStorage, module: string) {
  return (
    (await store.moduleLinks?.(module)) ??
    (await store.links()).filter(
      (link) => link.module === module && link.origin === "parse",
    )
  );
}

/** A module's values for this run (`runState`), made when first asked. */
export function runStateOf(
  states: Map<string, Map<string, unknown>>,
  id: string,
): Map<string, unknown> {
  let state = states.get(id);
  if (!state) states.set(id, (state = new Map<string, unknown>()));
  return state;
}
