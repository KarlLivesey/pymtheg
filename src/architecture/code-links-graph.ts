// SPDX-License-Identifier: MIT
/** Graph requests and the read-only graph view the code-link commands resolve against. */
import { holdsDesignLock } from "./design-lock.js";
import { existsSync } from "node:fs";
import type { GraphRequest, GraphResponse } from "../graph/commands.js";
import { graphLocations, locate } from "../graph/command-locations.js";
import { openSqliteGraphStore, SqliteGraphStore } from "../graph/store.js";
import { codeRange, madeByCall } from "../graph/symbol-code.js";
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
/**
 * The graph commands load with their first request: they bring in every
 * language module, which a process that reads designs and never runs a
 * graph request (Studio and the MCP server in a design-only project) does
 * not need.
 */
async function executeGraph(
  request: GraphRequest,
  options: { signal?: AbortSignal },
): Promise<GraphResponse> {
  const commands = await import("../graph/commands.js");
  return commands.executeGraph(request, options);
}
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
  // Under the design lock the stored graph is read, whoever asks: see
  // `syncedFirst`.
  if (!request.noSync && holdsDesignLock(request.root!))
    request = { ...request, noSync: true };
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

export async function syncGraph(
  root: string,
  options: CodeLinkOptions,
): Promise<{ summary: GraphSummary }> {
  if (options.synced) return { summary: options.synced };
  if (options.storedGraph) return storedGraph(root);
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
    warningsIncomplete: response.warnings.some(
      (w) => w.incomplete && w.code !== "unresolved-coverage",
    ),
  };
  return { summary };
}

/** `options` for a write, its graph brought up to date before the write takes
 * the design lock: a sync can wait for another process's index, and whoever
 * waits for one holds no other lock. What changes after it is not synced: the
 * write reads what is stored. */
export async function syncedFirst<T extends CodeLinkOptions>(
  root: string,
  options: T,
): Promise<T> {
  return options.noSync || options.storedGraph || options.synced
    ? options
    : { ...options, synced: (await syncGraph(root, options)).summary };
}

/** The graph as last indexed, read from the store without walking the
 * project: its recorded failed files, and no stale-file check. For answers
 * that only need code links' states from the last index (as Studio shows
 * them), where hashing every source file would cost more than the answer. */
export function storedGraph(root: string): { summary: GraphSummary } {
  const graph = openGraph(root);
  let failed: GraphSummary["failedFiles"] = [];
  if (graph)
    try {
      failed = graphStore.failedFiles(graph);
    } finally {
      graphStore.close(graph);
    }
  return {
    summary: {
      // Sync completeness is a property of a check this read does not make;
      // callers use it right after a completed sync, or for an answer
      // shown "as of the last index".
      complete: true,
      syncMode: "stored",
      failedFiles: failed,
      staleFiles: [],
      warnings: [
        "Read from the last index; files were not checked for changes.",
      ],
      warningsIncomplete: false,
    },
  };
}

export function openGraph(root: string): SqliteGraphStore | null {
  const path = storagePath(root, "graph");
  // No index yet: a read-only open cannot create one, and SQLite reports a
  // missing file as "unable to open database file", not ENOENT.
  if (!existsSync(path)) return null;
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
  /** The fingerprint a new link records: token basis when the graph has it. */
  fingerprint(symbol: GraphSymbol): CodeFingerprint;
  /** The fingerprint on a recorded link's basis, for comparing with it. */
  fingerprintAs(
    symbol: GraphSymbol,
    basis: CodeFingerprint["basis"],
  ): CodeFingerprint;
  inFile(path: string): GraphSymbol[];
  named(identity: string): GraphSymbol[];
  /** Its parse status, and why the graph has not all of it, if so. */
  fileStatus(path: string): { status: string; reason: string } | null;
  fileHash(path: string): string | undefined;
  /** Whether a file writes a name, anywhere in its text. */
  writes(path: string, name: string): boolean;
  /** The symbol's source text in the indexed snapshot ("" when unavailable). */
  text(symbol: GraphSymbol): string;
  /** Let go of the files read so far (their text, lines and symbols): a
   * batch reading one item's files at a time holds one item's worth. */
  forgetFiles(): void;
}

export function graphView(
  store: SqliteGraphStore,
  failed: GraphResponse["failedFiles"],
): GraphView {
  // Each file's parse status and first diagnostic, from the inventory: a
  // view answers every link of a plan, and reading a file's whole record
  // for its status, once per link, was most of a one-record edit.
  const inventory = new Map(
    graphStore.fileInventory(store).map((f) => [f.path, f] as const),
  );
  const incomplete = new Set(
    [...inventory.values()]
      .filter((f) => f.status !== "clean")
      .map((f) => f.module),
  );
  const locations = graphLocations(store);
  const sources = new Map<string, ReturnType<typeof graphStore.fileSnapshot>>();
  const source = (path: string) => {
    if (!sources.has(path))
      sources.set(path, graphStore.fileSnapshot(store, path));
    return sources.get(path);
  };
  const failedByPath = new Map(failed.map((f) => [f.path, f.reason]));
  /** Each file's symbols, read once for the view. */
  const fileSymbols = new Map<string, GraphSymbol[]>();
  const symbolsIn = (path: string) => {
    let symbols = fileSymbols.get(path);
    if (!symbols)
      fileSymbols.set(
        path,
        (symbols = graphStore.findSymbols(store, { file: path })),
      );
    return symbols;
  };
  // Resolution often checks the same declaration again after comparing siblings.
  // Keep only the last one in this snapshot, distinct even for overloads.
  let lastText:
    | { symbol: GraphSymbol; fingerprint: CodeFingerprint }
    | undefined;
  const textFingerprint = (symbol: GraphSymbol) => {
    if (lastText?.symbol === symbol) return lastText.fingerprint;
    const text = source(symbol.file)?.text ?? "";
    const code = codeRange(symbol);
    const fingerprint = fingerprintText(
      text.slice(code.start, code.end),
      attachedAttributes(text, symbol, symbolsIn(symbol.file)),
    );
    lastText = { symbol, fingerprint };
    return fingerprint;
  };
  const fingerprintAs = (
    symbol: GraphSymbol,
    basis: CodeFingerprint["basis"],
  ): CodeFingerprint => {
    const hashes = (symbol.data as { tokenHash?: unknown } | null)?.tokenHash;
    if (
      basis !== "tokens" ||
      !Array.isArray(hashes) ||
      hashes.length !== 2 ||
      !hashes.every((h) => typeof h === "string")
    )
      // Keep the cached hashes private.
      return { ...textFingerprint(symbol) };
    // Attributes and directives stay a text hash (they sit outside the range).
    return {
      basis: "tokens",
      signature: hashes[0] as string,
      body: hashes[1] as string,
      attributes: textFingerprint(symbol).attributes ?? "",
    };
  };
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
      line: locate(locations, symbol.file, symbol.range)?.line ?? null,
      ...(reason ? { reason } : {}),
    }),
    fingerprint: (symbol) => fingerprintAs(symbol, "tokens"),
    fingerprintAs,
    inFile: (path) => [...symbolsIn(path)],
    named: (identity) => graphStore.namedSymbols(store, identity, 10001),
    fileHash: (path) => source(path)?.hash,
    writes: (path, name) =>
      !!source(path)
        ?.text.match(/[\p{L}\p{M}\p{N}_]+/gu)
        ?.includes(name),
    text: (symbol) => {
      const { start, end } = codeRange(symbol);
      return (source(symbol.file)?.text ?? "").slice(start, end);
    },
    fileStatus: (path) => {
      if (failedByPath.has(path))
        return { status: "failed", reason: failedByPath.get(path)! };
      const file = inventory.get(path);
      if (!file) return null;
      if (file.status !== "clean")
        return {
          status: file.status,
          reason: file.diagnostic?.message ?? `File parsed ${file.status}`,
        };
      return { status: "clean", reason: file.leftOut ?? "" };
    },
    forgetFiles: () => {
      lastText = undefined;
      sources.clear();
      fileSymbols.clear();
      locations.files.clear();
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
  const count = view
    .inFile(ref.path)
    .filter((item) => sameIdentity(item, ref)).length;
  ref.siblings = count;
  if (madeByCall(symbol)) ref.macroCall = true;
  if (scoped(symbol)) {
    const fileHash = view.fileHash(ref.path);
    if (fileHash) ref.scope = { fileHash, count };
  }
  return ref;
}
