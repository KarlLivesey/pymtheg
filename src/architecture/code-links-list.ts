// SPDX-License-Identifier: MIT
/** Read-only link reports: list, check, requirements touched and link history. */
import { withoutLoginName } from "./recorded-author.js";
import type { GraphResponse } from "../graph/commands.js";
import type { GraphSymbol } from "../graph/types.js";
import { sha } from "./code-links-fingerprint.js";
import { graphView, runGraph } from "./code-links-graph.js";
import { openGraph } from "./stored-graph.js";
import { codeDifference } from "../shared/code-difference.js";
import * as graphStore from "../graph/store.js";
import { resolveAll } from "./code-links-resolve.js";
import {
  findLink,
  planningRecords,
  projectRoot,
  readLinks,
  recordLinks,
  selectRecord,
  withStore,
  withReadStore,
} from "./code-links-store.js";
import {
  CodeLinkError,
  codeLinkSchema,
  type CodeLinkOptions,
  type CodeLinkState,
  type CodeSymbolRef,
  type GraphSummary,
  type ResolvedCodeLink,
  type StoredCodeLink,
  type SymbolSummary,
} from "./code-links-types.js";
import { exportStoreRecordedHistory, storeCodeLinkRows } from "./store.js";

export interface ListCodeLinksInput extends CodeLinkOptions {
  /** Include a digest to guard subsequent acceptance of the current code. */
  includeSourceDigest?: boolean;
  /** Planning record (`R1`, `plan:R1` or title). */
  record?: string;
  /** These records' alone, by their exact IDs (`plan:R1`). */
  recordIds?: readonly string[];
  /** Graph selector; links whose current (or recorded) symbol it selects. */
  symbol?: string;
  /** Project-relative path; links whose current or recorded symbol is in it. */
  file?: string;
}

export interface ListCodeLinksResult {
  schema: typeof codeLinkSchema;
  links: ResolvedCodeLink[];
  counts: Record<CodeLinkState, number>;
  graph: GraphSummary;
}

const countStates = (links: ResolvedCodeLink[]) => {
  const counts: Record<CodeLinkState, number> = {
    ok: 0,
    changed: 0,
    moved: 0,
    ambiguous: 0,
    missing: 0,
    unverifiable: 0,
  };
  for (const l of links) counts[l.state]++;
  return counts;
};
export async function listCodeLinks(
  input: ListCodeLinksInput = {},
): Promise<ListCodeLinksResult> {
  const root = await projectRoot(input.root);
  return withStore(
    root,
    false,
    input.writer,
    async (store) => {
      const records = planningRecords(store);
      let links: StoredCodeLink[];
      if (input.recordIds)
        links = input.recordIds.flatMap((id) => recordLinks(store, id));
      else if (input.record === undefined) links = readLinks(store);
      else {
        const chosen = selectRecord(records, input.record);
        const id = chosen.ok
          ? chosen.record.id
          : input.record.startsWith("plan:")
            ? input.record
            : "plan:" + input.record;
        links = recordLinks(store, id);
      }
      let selected: string | null = null;
      if (input.symbol !== undefined) {
        const response = await runGraph(
          {
            command: "symbol",
            args: [input.symbol],
            root,
            noSync: input.noSync ?? false,
          },
          input.signal,
        );
        const symbol = (response.data as { symbol?: GraphSymbol } | null)
          ?.symbol;
        if (!symbol)
          throw new CodeLinkError(
            response.status === "ambiguous"
              ? "ambiguous-selector"
              : "selector-not-found",
            `Selector “${input.symbol}” does not select exactly one symbol (${response.status}). Use “graph symbol” to choose.`,
          );
        selected = symbol.id;
      }
      const { resolved, graph } = await resolveAll(root, links, records, {
        ...input,
        noSync: input.noSync || input.symbol !== undefined,
      });
      const filtered = resolved.filter(
        (r) =>
          (selected === null ||
            r.current?.graphId === selected ||
            (!r.current && r.link.hint.graphId === selected)) &&
          (input.file === undefined ||
            r.current?.path === input.file ||
            r.link.symbol.path === input.file),
      );
      return {
        schema: codeLinkSchema,
        links: filtered,
        counts: countStates(filtered),
        graph,
      };
    },
    false,
    input.designLoaded,
  );
}

export interface CheckCodeLinksInput extends CodeLinkOptions {
  /** Let `moved` links pass. Default false: a move is unconfirmed until refreshed. */
  allowMoved?: boolean;
}

export interface CheckCodeLinksResult extends ListCodeLinksResult {
  /** True when no link is missing, changed or unverifiable, nor moved (unless `allowMoved`), and every link's planning record exists. */
  passed: boolean;
  allowMoved: boolean;
  /** Links that fail the check (also included in `links`). */
  failing: string[];
  /** Links whose planning record no longer exists (also failing). */
  orphaned: string[];
  /** Names the planning records orphaned links point at, when there are any. */
  message?: string;
}

export const failsCheck = (r: ResolvedCodeLink, allowMoved = false) =>
  r.state === "ambiguous" ||
  r.state === "missing" ||
  r.state === "changed" ||
  r.state === "unverifiable" ||
  r.recordChanged ||
  // A link to a planning record that no longer exists points at nothing.
  !r.recordPresent ||
  (r.state === "moved" && !allowMoved);
export async function checkCodeLinks(
  input: CheckCodeLinksInput = {},
): Promise<CheckCodeLinksResult> {
  const { allowMoved = false, ...options } = input;
  const listed = await listCodeLinks(options);
  const failing = listed.links
    .filter((r) => failsCheck(r, allowMoved))
    .map((r) => r.link.id);
  const orphaned = listed.links.filter((r) => !r.recordPresent);
  return {
    ...listed,
    passed: failing.length === 0,
    allowMoved,
    failing,
    orphaned: orphaned.map((r) => r.link.id),
    ...(orphaned.length
      ? {
          message: `${orphaned.length} link${orphaned.length === 1 ? " names a planning record" : "s name planning records"} that no longer exist${orphaned.length === 1 ? "s" : ""}: ${orphaned
            .slice(0, 10)
            .map((r) => `${r.link.record} (link ${r.link.id.slice(0, 8)})`)
            .join(
              ", ",
            )}${orphaned.length > 10 ? ", …" : ""}. Restore the record, or remove the link.`,
        }
      : {}),
  };
}

export interface RequirementsForInput extends CodeLinkOptions {
  /** Graph selector (as `graph symbol`). Exactly one of symbol/file. */
  symbol?: string;
  /** Project-relative path. */
  file?: string;
  /** Also follow definite callers (transitively) of the symbol(s), depth-bounded. */
  impact?: boolean;
  /** Impact depth, 0–100 (default 5). */
  depth?: number;
}

export interface RequirementTouch {
  record: string;
  title: string | null;
  link: string;
  /** Symbol the link resolves to (or its recorded identity if unresolved). */
  symbol: SymbolSummary | CodeSymbolRef;
  state: CodeLinkState;
  /** `direct`: linked to the symbol/a symbol in the file; `caller`: linked to a definite caller. */
  via: "direct" | "caller";
  distance: number;
}

export interface NotFollowedCaller {
  graphId: string;
  identity: string;
  path: string;
  line: number | null;
  /** `possible`: an unresolved call that may reach it. */
  certainty: "possible";
}

export interface RequirementsForResult {
  schema: typeof codeLinkSchema;
  touched: RequirementTouch[];
  /** Records touched, deduplicated, in order of nearest distance. */
  records: string[];
  /** Impact traversal hit a bound, or unresolved calls exist (callers may be missing). */
  impactIncomplete: boolean;
  impactNotes: string[];
  /** The graph has no callers to give yet: another process has files or links
   * to publish, or the first index runs. */
  impactWithheld: boolean;
  /** Possible (unresolved) callers not followed; first 20. */
  notFollowed: NotFollowedCaller[];
  notFollowedCount: number;
  graph: GraphSummary;
}

export async function requirementsFor(
  input: RequirementsForInput,
): Promise<RequirementsForResult> {
  if ((input.symbol === undefined) === (input.file === undefined))
    throw new CodeLinkError(
      "invalid-input",
      "Give exactly one of a symbol selector or a file path",
    );
  const root = await projectRoot(input.root);
  return withReadStore(root, input, async (store) => {
    const records = planningRecords(store);
    const titles = { get: (id: string) => records.get(id)?.name };
    const { resolved, graph } = await resolveAll(
      root,
      readLinks(store),
      records,
      input,
    );
    const starts: string[] = [];
    let impactIncomplete = false;
    let impactWithheld = false;
    const impactNotes: string[] = [];
    const note = (message: string) => {
      impactIncomplete = true;
      if (!impactNotes.includes(message)) impactNotes.push(message);
    };
    const withheld = ({ data, syntaxOnly, warnings }: GraphResponse) => {
      if ((data && !syntaxOnly) || !input.impact) return;
      impactIncomplete = impactWithheld = true;
      for (const w of warnings) if (w.incomplete) note(w.message);
    };
    if (input.symbol !== undefined) {
      const response = await runGraph(
        { command: "symbol", args: [input.symbol], root, noSync: true },
        input.signal,
      );
      const symbol = (response.data as { symbol?: GraphSymbol } | null)?.symbol;
      if (!symbol)
        throw new CodeLinkError(
          response.status === "ambiguous"
            ? "ambiguous-selector"
            : "selector-not-found",
          `Selector “${input.symbol}” does not select exactly one symbol (${response.status}). Use “graph symbol” to choose.`,
        );
      starts.push(symbol.id);
    } else {
      const response = await runGraph(
        {
          command: "file",
          args: [input.file!],
          root,
          noSync: true,
          limit: 10000,
        },
        input.signal,
      );
      withheld(response);
      for (const s of (response.data?.symbols ?? []) as GraphSymbol[])
        starts.push(s.id);
    }
    const distance = new Map<string, number>(starts.map((id) => [id, 0]));
    // Callers the traversal saw but did not follow as definite.
    const skipped = new Map<string, NotFollowedCaller>();
    const skip = (
      symbol: GraphSymbol & { line?: number },
      certainty: NotFollowedCaller["certainty"],
    ) => {
      const key = symbol.id + ":" + certainty;
      if (!skipped.has(key) && !distance.has(symbol.id))
        skipped.set(key, {
          graphId: symbol.id,
          identity: symbol.identity,
          path: symbol.file,
          line: typeof symbol.line === "number" ? symbol.line : null,
          certainty,
        });
    };
    if (input.impact)
      for (const id of starts) {
        const response = await runGraph(
          {
            command: "impact",
            args: [id],
            root,
            noSync: true,
            depth: input.depth ?? 5,
          },
          input.signal,
        );
        if (response.truncated) impactIncomplete = true;
        withheld(response);
        for (const w of response.warnings)
          if (["unresolved-coverage", "query-bound"].includes(w.code))
            note(w.message);
        for (const caller of (response.data?.callers ?? []) as {
          symbol: GraphSymbol;
          certainty: string;
          distance: number;
        }[])
          if (caller.certainty === "definite")
            distance.set(
              caller.symbol.id,
              Math.min(
                distance.get(caller.symbol.id) ?? Infinity,
                caller.distance,
              ),
            );
          else {
            impactIncomplete = true;
            skip(caller.symbol, "possible");
          }
        for (const report of (response.data?.possibleCallers ?? []) as {
          links?: { source?: (GraphSymbol & { line?: number }) | null }[];
        }[])
          for (const possible of report.links ?? [])
            if (possible.source) {
              impactIncomplete = true;
              skip(possible.source, "possible");
            }
      }
    for (const key of [...skipped.keys()])
      if (distance.has(skipped.get(key)!.graphId)) skipped.delete(key);
    const touched: RequirementTouch[] = [];
    for (const r of resolved) {
      const id = r.current?.graphId ?? null;
      const inFile =
        input.file !== undefined &&
        (r.current?.path === input.file ||
          (!r.current && r.link.symbol.path === input.file));
      const d = id !== null ? distance.get(id) : undefined;
      if (d === undefined && !inFile) continue;
      touched.push({
        record: r.link.record,
        title: titles.get(r.link.record) ?? null,
        link: r.link.id,
        symbol: r.current ?? r.link.symbol,
        state: r.state,
        via: d === undefined || d === 0 ? "direct" : "caller",
        distance: d ?? 0,
      });
    }
    touched.sort(
      (a, b) =>
        a.distance - b.distance ||
        (a.record < b.record ? -1 : a.record > b.record ? 1 : 0),
    );
    return {
      schema: codeLinkSchema,
      touched,
      records: [...new Set(touched.map((t) => t.record))],
      impactIncomplete,
      impactNotes,
      impactWithheld,
      notFollowed: [...skipped.values()].slice(0, 20),
      notFollowedCount: skipped.size,
      graph,
    };
  });
}

export interface CodeLinkHistoryEntry {
  /** Link UUID. */
  link: string;
  /** Earlier link UUID for the same key (re-added after removal). */
  previous: string | null;
  sequence: number;
  time: string;
  author: string;
  change: "added" | "updated" | "removed";
  record: string;
  symbol: CodeSymbolRef;
  /** False for legacy/concurrent history whose old body was not retained. */
  pathKnown: boolean;
}

export interface CodeLinkHistoryResult {
  schema: typeof codeLinkSchema;
  entries: CodeLinkHistoryEntry[];
}

/** Recorded changes for code links, in recorded-change order. */
export async function codeLinkHistory(
  input: CodeLinkOptions = {},
): Promise<CodeLinkHistoryResult> {
  const root = await projectRoot(input.root);
  return withReadStore(root, input, async (store) => {
    if (!store) return { schema: codeLinkSchema, entries: [] };
    const exported = exportStoreRecordedHistory(store);
    const changes = await withoutLoginName(root, exported.changes);
    const linkRecords = new Map(
      exported.records
        .filter((r) => r.kind === "code-link")
        .map((r) => [r.id, r]),
    );
    const bodies = new Map(readLinks(store, true).map((l) => [l.id, l]));
    const rows = new Map(storeCodeLinkRows(store).map((row) => [row.id, row]));
    const entries: CodeLinkHistoryEntry[] = [];
    for (const change of changes)
      for (const delta of change.changes) {
        const record = linkRecords.get(delta.record);
        const body = bodies.get(delta.record);
        if (!record || !body) continue;
        const hash = delta.after ?? delta.before;
        const row = rows.get(delta.record)!;
        const original = JSON.parse(record.key) as [
          string,
          string,
          string,
          string,
          string,
          number,
        ];
        const historical =
          hash === sha(row.body)
            ? body.symbol
            : hash
              ? body.pathHistory?.[hash]
              : undefined;
        const first =
          delta.before === null
            ? {
                ...body.symbol,
                language: original[1],
                path: original[2],
                kind: original[3],
                identity: original[4],
                ordinal: original[5],
              }
            : undefined;
        const symbol = historical ?? first;
        entries.push({
          link: delta.record,
          previous: record.previous ?? null,
          sequence: change.sequence,
          time: change.time,
          author: change.origin.author,
          change:
            delta.after === null
              ? "removed"
              : delta.before === null
                ? "added"
                : "updated",
          record: body.record,
          symbol: symbol ?? {
            ...body.symbol,
            path: "[historical path unavailable]",
          },
          pathKnown: symbol !== undefined,
        });
      }
    return { schema: codeLinkSchema, entries };
  });
}

export interface CodeLinkDifferenceInput extends CodeLinkOptions {
  /** Link UUID, or a unique prefix of at least 8 characters. */
  link: string;
}
export interface CodeLinkDifferenceResult {
  schema: typeof codeLinkSchema;
  linkId: string;
  state: CodeLinkState;
  /** False when no baseline or no current code can be compared; `reason` says why. */
  available: boolean;
  reason: string;
  /** Bounded display diff from the reviewed text to the current code. */
  difference: ReturnType<typeof codeDifference> | null;
  graph: GraphSummary;
}
/** What changed in a link's code since it was linked or last refreshed. */
export async function codeLinkDifference(
  input: CodeLinkDifferenceInput,
): Promise<CodeLinkDifferenceResult> {
  const root = await projectRoot(input.root);
  return withReadStore(root, input, async (store) => {
    const link = findLink(readLinks(store), input.link);
    const { resolved, graph } = await resolveAll(
      root,
      [link],
      planningRecords(store),
      input,
    );
    const r = resolved[0]!;
    const result = (available: boolean, reason: string, current = "") => ({
      schema: codeLinkSchema,
      linkId: link.id,
      state: r.state,
      available,
      reason,
      difference: available
        ? codeDifference(link.reviewedText ?? "", current)
        : null,
      graph,
    });
    if (link.reviewedText === undefined)
      return result(
        false,
        "This link keeps no reviewed code to compare with: it was made before Pymtheg kept it, or its symbol is very long. Review the current code and refresh the link to keep a baseline.",
      );
    const codeGraph = r.current ? openGraph(root) : null;
    if (!r.current || !codeGraph) return result(false, r.message);
    try {
      const current = graphStore.readCommandSnapshot(codeGraph, () => {
        const symbol = graphStore.getSymbol(codeGraph, r.current!.graphId);
        return symbol ? graphView(codeGraph, []).text(symbol) : null;
      });
      return current === null
        ? result(false, "Graph changed while reading the code; retry.")
        : result(true, r.message, current);
    } finally {
      graphStore.close(codeGraph);
    }
  });
}
