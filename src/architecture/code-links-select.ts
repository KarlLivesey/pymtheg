// SPDX-License-Identifier: MIT
/** Choosing one graph symbol by selector and capturing what a link records about it. */
import type { GraphSymbol } from "../graph/types.js";
import { identity } from "../shared/identity.js";
import {
  graphView,
  openGraph,
  runGraph,
  symbolReference,
} from "./code-links-graph.js";
import { recordTwins } from "./code-links-resolve.js";
import {
  CodeLinkError,
  type CodeFingerprint,
  type CodeLinkOptions,
  type CodeSymbolRef,
  type GraphSummary,
  type StoredCodeLink,
  type SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";
import { queryBoundWarning } from "../graph/query-bound.js";

export type LocatedSymbol = GraphSymbol & { line?: number };

export const summarizeLocated = (s: LocatedSymbol): SymbolSummary => ({
  graphId: s.id,
  language: s.module,
  path: s.file,
  kind: s.kind,
  identity: s.identity,
  name: s.name,
  line: typeof s.line === "number" ? s.line : null,
});

export interface SymbolChoice {
  graph: GraphSummary;
  failedFiles: GraphSummary["failedFiles"];
  /** The one selected symbol, or null with the matches and a message. */
  symbol: LocatedSymbol | null;
  matches: SymbolSummary[];
  /** Why no single symbol was selected (empty when one was). */
  message: string;
}

/** Selects exactly one symbol as `pymtheg graph symbol` does. */
export async function chooseSymbol(
  root: string,
  selector: string,
  options: CodeLinkOptions,
): Promise<SymbolChoice> {
  return (await chooseSymbols(root, [selector], options))[0]!;
}

/** `chooseSymbol` of each of `selectors`, answered by one graph command:
 * each chosen, or not, exactly as it is alone. */
export async function chooseSymbols(
  root: string,
  selectors: readonly string[],
  options: CodeLinkOptions,
): Promise<SymbolChoice[]> {
  if (!selectors.length) return [];
  const response = await runGraph(
    {
      command: "symbol",
      args: selectors,
      root,
      noSync: !!options.synced || (options.noSync ?? false),
      eachInput: true,
    },
    options.signal,
  );
  const shared: GraphSummary = options.synced ?? {
    complete: response.sync.complete,
    syncMode: response.sync.mode,
    failedFiles: response.failedFiles,
    staleFiles: response.staleFiles.map((f) => f.path),
    warnings: response.warnings.map((w) => `${w.code}: ${w.message}`),
    warningsIncomplete: response.warnings.some((w) => w.incomplete),
  };
  const data = (response.data ?? {}) as {
    inputs?: {
      matches: LocatedSymbol[];
      truncated: boolean;
      nearMatches?: LocatedSymbol[];
    }[];
  };
  const failedNote = response.failedFiles.length
    ? ` Failed files may hide it: ${response.failedFiles.map((f) => f.path).join(", ")}.`
    : "";
  return selectors.map((selector, i) => {
    const input = data.inputs?.[i];
    // An input cut at the query's bound carries the bound's warning, as its
    // own command's answer would; the others do not.
    const graph: GraphSummary = input?.truncated
      ? {
          ...shared,
          warnings: [
            ...shared.warnings,
            `${queryBoundWarning.code}: ${queryBoundWarning.message}`,
          ],
          warningsIncomplete: true,
        }
      : shared;
    // One match, all of them read: the symbol a single selector's command
    // gives (`symbol`).
    if (input && input.matches.length === 1 && !input.truncated)
      return {
        graph,
        failedFiles: response.failedFiles,
        symbol: input.matches[0]!,
        matches: [],
        message: "",
      };
    const matches = (input?.matches ?? []).map(summarizeLocated);
    const near = input?.nearMatches ?? [];
    return {
      graph,
      failedFiles: response.failedFiles,
      symbol: null,
      matches,
      message: matches.length
        ? `Selector “${selector}” matches ${matches.length} symbols; choose one (a symbol: ID or path:line).`
        : !response.indexExists && !response.data
          ? `Not indexed yet: run ${identity.cli} graph index (over MCP, code_graph with action index). Nothing can be looked up in this project before.`
          : `No symbol matches “${selector}”.${failedNote}${near.length ? ` Near matches (not selected): ${near.map((s) => `“${s.identity}” at ${s.file}${typeof s.line === "number" ? ":" + s.line : ""}`).join("; ")}.` : ""}`,
    };
  });
}

export interface CapturedSymbol {
  fingerprint: CodeFingerprint;
  ref: CodeSymbolRef;
  twins: StoredCodeLink["twins"];
  /** The symbol's source text in the indexed snapshot. */
  text: string;
  /** `clean` unless the symbol's file failed or only partly parsed. */
  fileState: string;
  reason: string;
}

/** What a link records about a selected symbol, read from one graph snapshot. */
export function captureSymbol(
  root: string,
  symbol: LocatedSymbol,
  failedFiles: GraphSummary["failedFiles"],
  verb: string,
): CapturedSymbol {
  return captureSymbols(root, [symbol], failedFiles, verb)[0]!;
}

/** `captureSymbol` of each of `symbols`, read from one graph snapshot with
 * one view, one symbol's files held at a time. A symbol gone from the graph since it was chosen fails them
 * all, as it fails a single capture. */
export function captureSymbols(
  root: string,
  symbols: readonly LocatedSymbol[],
  failedFiles: GraphSummary["failedFiles"],
  verb: string,
): CapturedSymbol[] {
  if (!symbols.length) return [];
  const codeGraph = openGraph(root)!;
  try {
    return graphStore.readCommandSnapshot(codeGraph, () => {
      const view = graphView(codeGraph, failedFiles);
      return symbols.map((symbol) => {
        // The files one capture read are let go before the next, as when
        // each is captured alone.
        view.forgetFiles();
        const current = graphStore.getSymbol(codeGraph, symbol.id);
        if (!current)
          throw new CodeLinkError(
            "graph-changed",
            `Graph changed while ${verb}; retry.`,
          );
        const state = view.fileStatus(symbol.file);
        return {
          fingerprint: view.fingerprint(current),
          text: view.text(current),
          ref: symbolReference(view, current),
          twins: recordTwins(view, current),
          fileState: state?.status ?? "missing",
          reason: state?.reason ?? "",
        };
      });
    });
  } finally {
    graphStore.close(codeGraph);
  }
}

/** Graph symbol kinds (any language) that can carry each planned code kind.
 * A function may be a method or a function-valued constant or variable. */
const fitting: Record<string, readonly string[]> = {
  module: ["module", "package", "file", "namespace"],
  type: [
    "struct",
    "class",
    "enum",
    "type",
    "alias",
    "union",
    "interface",
    "trait",
  ],
  interface: ["interface", "trait"],
  function: ["function", "method", "constant", "const", "variable", "var"],
  method: ["method", "function", "getter", "setter", "constructor", "property"],
  field: ["field", "property", "variant", "enum-member"],
  constant: ["const", "constant", "static", "var", "variable", "enum-member"],
};

/** Whether a plan kind names code (a module, type, function…). */
export const namesCode = (planKind: string) => Object.hasOwn(fitting, planKind);

/** Can a symbol of this graph kind carry a record of this plan kind? Always
 * for kinds that do not name code (requirement, decision, …). */
export function kindFits(planKind: string | undefined, symbolKind: string) {
  const kinds = planKind === undefined ? undefined : fitting[planKind];
  return !kinds || kinds.includes(symbolKind);
}

/** A warning (never a refusal) when a planned code item is linked to a
 * symbol of a kind that cannot carry it, e.g. a planned function to a struct. */
export function kindWarning(
  recordId: string,
  planKind: string | undefined,
  symbol: Pick<GraphSymbol, "kind" | "identity">,
): string | null {
  if (kindFits(planKind, symbol.kind)) return null;
  return `${recordId} is a planned ${planKind} but ${symbol.identity} is a ${symbol.kind}; check that this is the intended symbol.`;
}
