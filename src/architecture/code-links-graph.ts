// SPDX-License-Identifier: MIT
/** Graph requests and the read-only graph view the code-link commands resolve against. */
import {
  executeGraph,
  type GraphRequest,
  type GraphResponse,
} from "../graph/commands.js";
import { GraphLocations } from "../graph/command-locations.js";
import { openSqliteGraphStore, SqliteGraphStore } from "../graph/store.js";
import type { GraphSymbol } from "../graph/types.js";
import { storagePath } from "../storage/local.js";
import {
  attachedAttributes,
  fingerprintText,
} from "./code-links-fingerprint.js";
import type {
  CodeFingerprint,
  CodeLinkOptions,
  CodeSymbolRef,
  GraphSummary,
  SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";

/** Syncs the graph exactly as `pymtheg graph` queries do and summarises completeness. */
/** Runs one graph request (the link commands' syncs and queries). */
export type GraphRunner = (
  request: GraphRequest,
  signal: AbortSignal | undefined,
) => Promise<GraphResponse>;
let graphRunner: GraphRunner = (request, signal) =>
  executeGraph(request, signal ? { signal } : {});
/**
 * C-50: the CLI runs the link commands' graph work in its cancellable
 * worker (`runGraphInWorker`), so a sync stuck in a language module ends on
 * a signal, as `graph` does. Elsewhere (the MCP links worker, already off
 * the main thread) it runs in place.
 */
export function useGraphRunner(run: GraphRunner): void {
  graphRunner = run;
}

/**
 * One graph request of a link command. A query without a sync (`noSync`)
 * never indexes, so no language module runs: it is a bounded read of the
 * store, and it runs in place (C-50 review: `link touched --impact` started
 * one worker per symbol). A signal that arrives while it runs is handled
 * when it returns, and the command then stops: the query's answer is not
 * used, and the command exits 130, as one interrupted in the worker does.
 * Only a request that may sync goes to the runner.
 */
export async function runGraph(
  request: GraphRequest,
  signal: AbortSignal | undefined,
): Promise<GraphResponse> {
  if (!request.noSync) return graphRunner(request, signal);
  const response = await executeGraph(request, signal ? { signal } : {});
  if (signal) {
    await pastPendingSignals();
    signal.throwIfAborted();
  }
  return response;
}

/**
 * Resolves after the event loop has passed a poll phase, where Node runs
 * the handler of a signal delivered before this was called: an immediate,
 * a timer (the next loop's timers phase), then an immediate again, which
 * runs after that loop's poll phase. An order of phases, not a wait.
 */
async function pastPendingSignals(): Promise<void> {
  await new Promise(setImmediate);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise(setImmediate);
}

export async function syncGraph(root: string, options: CodeLinkOptions) {
  // A path query with a fixed name: the answer is unused; only the sync and
  // failure/stale reports are read.
  const response = await runGraph(
    {
      command: "file",
      args: ["pymtheg-code-links-sync-probe"],
      root,
      noSync: options.noSync ?? false,
    },
    options.signal,
  );
  const summary: GraphSummary = {
    complete: response.sync.complete,
    syncMode: response.sync.mode,
    failedFiles: response.failedFiles,
    staleFiles: response.staleFiles.map((f) => f.path),
    warnings: response.warnings
      .filter((w) => w.code !== "unresolved-coverage")
      .map((w) => `${w.code}: ${w.message}`),
  };
  return { response, summary };
}

export function openGraph(root: string): SqliteGraphStore | null {
  const path = storagePath(root, "graph");
  try {
    return openSqliteGraphStore(path, undefined, { readOnly: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface GraphView {
  hasIncomplete(language: string): boolean;
  summarize(symbol: GraphSymbol, reason?: string): SymbolSummary;
  fingerprint(symbol: GraphSymbol): CodeFingerprint;
  inFile(path: string): GraphSymbol[];
  named(identity: string): GraphSymbol[];
  fileStatus(path: string): { status: string; reason: string } | null;
  fileHash(path: string): string | undefined;
}

export function graphView(
  store: SqliteGraphStore,
  failed: GraphResponse["failedFiles"],
): GraphView {
  const incomplete = new Set(
    graphStore
      .fileInventory(store)
      .filter((f) => f.status !== "clean")
      .map((f) => f.module),
  );
  const locations = new GraphLocations(store);
  const sources = new Map<string, ReturnType<typeof graphStore.fileSnapshot>>();
  const source = (path: string) => {
    if (!sources.has(path))
      sources.set(path, graphStore.fileSnapshot(store, path));
    return sources.get(path);
  };
  const failedByPath = new Map(failed.map((f) => [f.path, f.reason]));
  const fileSymbols = new Map<string, GraphSymbol[]>();
  return {
    hasIncomplete: (language) =>
      incomplete.has(language) ||
      failed.some((f) => f.language === language || f.language === null),
    summarize: (symbol, reason) => ({
      graphId: symbol.id,
      language: symbol.module,
      path: symbol.file,
      kind: symbol.kind,
      identity: symbol.identity,
      name: symbol.name,
      line: locations.locate(symbol.file, symbol.range)?.line ?? null,
      ...(reason ? { reason } : {}),
    }),
    fingerprint: (symbol) => {
      const text = source(symbol.file)?.text ?? "";
      if (!fileSymbols.has(symbol.file))
        fileSymbols.set(
          symbol.file,
          graphStore.findSymbols(store, { file: symbol.file }),
        );
      return fingerprintText(
        text.slice(symbol.range.start, symbol.range.end),
        attachedAttributes(text, symbol, fileSymbols.get(symbol.file)!),
      );
    },
    inFile: (path) => graphStore.findSymbols(store, { file: path }),
    named: (identity) => graphStore.namedSymbols(store, identity, 10001),
    fileHash: (path) => source(path)?.hash,
    fileStatus: (path) => {
      if (failedByPath.has(path))
        return { status: "failed", reason: failedByPath.get(path)! };
      const file = graphStore.getFile(store, path);
      if (!file) return null;
      if (file.result.status !== "clean")
        return {
          status: file.result.status,
          reason:
            file.result.diagnostics[0]?.message ??
            `File parsed ${file.result.status}`,
        };
      return { status: "clean", reason: "" };
    },
  };
}

export const sameIdentity = (s: GraphSymbol, ref: CodeSymbolRef) =>
  s.module === ref.language &&
  s.kind === ref.kind &&
  s.identity === ref.identity;

export const scoped = ({ data }: GraphSymbol) =>
  !!data &&
  typeof data === "object" &&
  !Array.isArray(data) &&
  data.scoped === true;

export function symbolReference(
  view: GraphView,
  symbol: GraphSymbol,
): CodeSymbolRef {
  const ref: CodeSymbolRef = {
    language: symbol.module,
    path: symbol.file,
    kind: symbol.kind,
    identity: symbol.identity,
    name: symbol.name,
    ordinal: symbol.ordinal,
  };
  if (scoped(symbol)) {
    const fileHash = view.fileHash(ref.path);
    if (fileHash)
      ref.scope = {
        fileHash,
        count: view.inFile(ref.path).filter((item) => sameIdentity(item, ref))
          .length,
      };
  }
  return ref;
}

const summarizeLocated = (
  s: GraphSymbol & { line?: number },
): SymbolSummary => ({
  graphId: s.id,
  language: s.module,
  path: s.file,
  kind: s.kind,
  identity: s.identity,
  name: s.name,
  line: typeof s.line === "number" ? s.line : null,
});

/** One symbol chosen by a `graph symbol` selector, or the graph's matches and
 * why none was chosen. Used by `link add` and `link refresh --to`. */
export async function selectSymbol(
  root: string,
  selector: string,
  noSync: boolean,
  signal: AbortSignal | undefined,
): Promise<{
  graph: GraphSummary;
  symbol: (GraphSymbol & { line?: number }) | null;
  matches: SymbolSummary[];
  message: string;
}> {
  const response = await runGraph(
    { command: "symbol", args: [selector], root, noSync },
    signal,
  );
  const graph: GraphSummary = {
    complete: response.sync.complete,
    syncMode: response.sync.mode,
    failedFiles: response.failedFiles,
    staleFiles: response.staleFiles.map((f) => f.path),
    warnings: response.warnings.map((w) => `${w.code}: ${w.message}`),
  };
  const data = (response.data ?? {}) as {
    symbol?: GraphSymbol & { line?: number };
    inputs?: {
      matches: (GraphSymbol & { line?: number })[];
      nearMatches?: (GraphSymbol & { line?: number })[];
    }[];
  };
  if (data.symbol)
    return { graph, symbol: data.symbol, matches: [], message: "" };
  const matches = (data.inputs?.[0]?.matches ?? []).map(summarizeLocated);
  const near = data.inputs?.[0]?.nearMatches ?? [];
  const failedNote = response.failedFiles.length
    ? ` Failed files may hide it: ${response.failedFiles.map((f) => f.path).join(", ")}.`
    : "";
  return {
    graph,
    symbol: null,
    matches,
    message: matches.length
      ? `Selector “${selector}” matches ${matches.length} symbols; choose one (a symbol: ID or path:line).`
      : `No symbol matches “${selector}”.${failedNote}${near.length ? ` Near matches (not selected): ${near.map((s) => `“${s.identity}” at ${s.file}${typeof s.line === "number" ? ":" + s.line : ""}`).join("; ")}.` : ""}`,
  };
}
