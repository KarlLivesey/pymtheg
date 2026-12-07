// SPDX-License-Identifier: MIT
/** Choosing one graph symbol by selector and capturing what a link records about it. */
import type { GraphSymbol } from "../graph/types.js";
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
  const response = await runGraph(
    {
      command: "symbol",
      args: [selector],
      root,
      noSync: options.noSync ?? false,
    },
    options.signal,
  );
  const graph: GraphSummary = {
    complete: response.sync.complete,
    syncMode: response.sync.mode,
    failedFiles: response.failedFiles,
    staleFiles: response.staleFiles.map((f) => f.path),
    warnings: response.warnings.map((w) => `${w.code}: ${w.message}`),
    warningsIncomplete: response.warnings.some((w) => w.incomplete),
  };
  const data = (response.data ?? {}) as {
    symbol?: LocatedSymbol;
    inputs?: { matches: LocatedSymbol[]; nearMatches?: LocatedSymbol[] }[];
  };
  if (data.symbol)
    return {
      graph,
      failedFiles: response.failedFiles,
      symbol: data.symbol,
      matches: [],
      message: "",
    };
  const matches = (data.inputs?.[0]?.matches ?? []).map(summarizeLocated);
  const near = data.inputs?.[0]?.nearMatches ?? [];
  const failedNote = response.failedFiles.length
    ? ` Failed files may hide it: ${response.failedFiles.map((f) => f.path).join(", ")}.`
    : "";
  return {
    graph,
    failedFiles: response.failedFiles,
    symbol: null,
    matches,
    message: matches.length
      ? `Selector “${selector}” matches ${matches.length} symbols; choose one (a symbol: ID or path:line).`
      : `No symbol matches “${selector}”.${failedNote}${near.length ? ` Near matches (not selected): ${near.map((s) => `“${s.identity}” at ${s.file}${typeof s.line === "number" ? ":" + s.line : ""}`).join("; ")}.` : ""}`,
  };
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
  const codeGraph = openGraph(root)!;
  try {
    return graphStore.readCommandSnapshot(codeGraph, () => {
      const view = graphView(codeGraph, failedFiles);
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
