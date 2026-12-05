// SPDX-License-Identifier: MIT
/** R1-D: links from planning records (requirements) to code symbols.
 *
 * Links are shared planning data: they live in the planning database
 * (`.pymtheg/shared/architecture.sqlite`, table `code_links`) behind the
 * storage boundary, with a recorded change for every add, refresh and removal.
 * The rebuildable code graph is only read, never relied on to keep a link.
 * States are computed on demand against the current (synced) graph. A link is
 * never dropped or retargeted silently: a changed or missing target is
 * reported, and only `refreshCodeLink` (an explicit request) re-records it.
 *
 * Every exported function returns plain JSON-safe data and writes nothing to
 * stdout/stderr, so CLI and MCP wrappers only format. */
import type { GraphSymbol } from "../graph/types.js";
import {
  graphView,
  openGraph,
  runGraph,
  symbolReference,
} from "./code-links-graph.js";
import { recordTwins, resolveAll } from "./code-links-resolve.js";
import {
  planningRecords,
  projectRoot,
  readLinks,
  selectRecord,
  withStore,
} from "./code-links-store.js";
import {
  CodeLinkError,
  codeLinkSchema,
  type CodeFingerprint,
  type CodeSymbolRef,
  type CodeLinkOptions,
  type GraphSummary,
  type StoredCodeLink,
  type SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";
import { writeStoreCodeLink } from "./store.js";

export {
  CodeLinkError,
  codeLinkSchema,
  type CodeFingerprint,
  type CodeLinkErrorCode,
  type CodeLinkOptions,
  type CodeLinkState,
  type CodeSymbolRef,
  type GraphSummary,
  type ResolvedCodeLink,
  type StoredCodeLink,
  type SymbolSummary,
} from "./code-links-types.js";
export {
  fingerprintText,
  goDirectives,
  rustOuterAttributes,
} from "./code-links-fingerprint.js";
export { useGraphRunner } from "./code-links-graph.js";
export {
  createRequirement,
  refreshCodeLink,
  removeCodeLink,
  type CodeLinkIdInput,
  type CreateRequirementInput,
  type CreateRequirementResult,
  type RefreshCodeLinkResult,
  type RemoveCodeLinkResult,
} from "./code-links-edit.js";
export {
  checkCodeLinks,
  codeLinkHistory,
  failsCheck,
  listCodeLinks,
  requirementsFor,
  type CheckCodeLinksInput,
  type CheckCodeLinksResult,
  type CodeLinkHistoryEntry,
  type CodeLinkHistoryResult,
  type ListCodeLinksInput,
  type ListCodeLinksResult,
  type NotFollowedCaller,
  type RequirementTouch,
  type RequirementsForInput,
  type RequirementsForResult,
} from "./code-links-list.js";

export interface CreateCodeLinkInput extends CodeLinkOptions {
  /** Planning record: `R1`, `plan:R1` or its exact title. */
  record: string;
  /** Exactly as `pymtheg graph symbol` accepts: name, qualified identity, `symbol:…` ID, `path:line[:column]`. */
  selector: string;
  note?: string;
}

export interface CreateCodeLinkResult {
  schema: typeof codeLinkSchema;
  /** Machine-readable outcome. `created`; `already-linked` (same link active,
   * nothing changed); every other value means nothing was written. */
  status:
    | "created"
    | "already-linked"
    | "ambiguous-selector"
    | "selector-not-found"
    | "record-not-found"
    | "record-ambiguous"
    | "failed-file";
  link: StoredCodeLink | null;
  /** Ambiguous/not-found selector: the graph's matches (nothing created). */
  matches: SymbolSummary[];
  records: { id: string; title: string }[];
  graph: GraphSummary | null;
  message: string;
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
export async function createCodeLink(
  input: CreateCodeLinkInput,
): Promise<CreateCodeLinkResult> {
  const root = await projectRoot(input.root);
  return withStore(root, true, input.writer, async (store) => {
    const records = planningRecords(store);
    const chosen = selectRecord(records, input.record);
    const empty = { link: null, matches: [], records: [], graph: null };
    if (!chosen.ok)
      return {
        schema: codeLinkSchema,
        ...empty,
        status: chosen.matches.length ? "record-ambiguous" : "record-not-found",
        records: chosen.matches.map((r) => ({ id: r.id, title: r.name })),
        message: chosen.matches.length
          ? `“${input.record}” names several planning records; use a record ID. Nothing was linked.`
          : `No planning record “${input.record}”. Create it with “link requirement”. Nothing was linked.`,
      };
    const response = await runGraph(
      {
        command: "symbol",
        args: [input.selector],
        root,
        noSync: input.noSync ?? false,
      },
      input.signal,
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
    if (!data.symbol) {
      const matches = (data.inputs?.[0]?.matches ?? []).map(summarizeLocated);
      const near = data.inputs?.[0]?.nearMatches ?? [];
      const failedNote = response.failedFiles.length
        ? ` Failed files may hide it: ${response.failedFiles.map((f) => f.path).join(", ")}.`
        : "";
      return {
        schema: codeLinkSchema,
        ...empty,
        graph,
        status: matches.length ? "ambiguous-selector" : "selector-not-found",
        matches,
        message: matches.length
          ? `Selector “${input.selector}” matches ${matches.length} symbols; choose one (a symbol: ID or path:line). Nothing was linked.`
          : `No symbol matches “${input.selector}”.${failedNote}${near.length ? ` Near matches (not selected): ${near.map((s) => `“${s.identity}” at ${s.file}${typeof s.line === "number" ? ":" + s.line : ""}`).join("; ")}.` : ""} Nothing was linked.`,
      };
    }
    const symbol = data.symbol;
    const codeGraph = openGraph(root)!;
    let fingerprint: CodeFingerprint,
      fileState: string,
      reason: string,
      ref: CodeSymbolRef,
      twins: StoredCodeLink["twins"];
    try {
      ({ fingerprint, fileState, reason, ref, twins } =
        graphStore.readCommandSnapshot(codeGraph, () => {
          const view = graphView(codeGraph, response.failedFiles);
          const current = graphStore.getSymbol(codeGraph, symbol.id);
          if (!current)
            throw new CodeLinkError(
              "graph-changed",
              "Graph changed while linking; retry.",
            );
          const state = view.fileStatus(symbol.file);
          return {
            fingerprint: view.fingerprint(current),
            ref: symbolReference(view, current),
            twins: recordTwins(view, current),
            fileState: state?.status ?? "missing",
            reason: state?.reason ?? "",
          };
        }));
    } finally {
      graphStore.close(codeGraph);
    }
    if (fileState !== "clean")
      return {
        schema: codeLinkSchema,
        ...empty,
        graph,
        status: "failed-file",
        message: `File ${symbol.file} is ${fileState}${reason ? ` (${reason})` : ""}; links into code that did not parse cleanly are refused. Nothing was linked.`,
      };
    const value = {
      record: chosen.record.id,
      symbol: ref,
      fingerprint,
      hint: { line: symbol.line ?? 0, graphId: symbol.id },
      twins,
      created: new Date().toISOString(),
      refreshed: null,
      note: input.note ?? "",
    };
    if (input.writer) value.created = input.writer.now();
    const key = JSON.stringify([
      chosen.record.id,
      ref.language,
      ref.path,
      ref.kind,
      ref.identity,
      ref.ordinal,
    ]);
    // A link whose symbol has since moved keeps its original key; still refuse a
    // second active link from the same record to the same current symbol.
    const existing = readLinks(store).find(
      (l) => l.record === chosen.record.id && l.hint.graphId === symbol.id,
    );
    const written = existing
      ? { id: existing.id, changed: false }
      : writeStoreCodeLink(store!, key, value, true);
    const link = readLinks(store).find((l) => l.id === written.id)!;
    return {
      schema: codeLinkSchema,
      ...empty,
      graph,
      status: written.changed ? "created" : "already-linked",
      link,
      message: written.changed
        ? `Linked ${chosen.record.id} to ${ref.language} ${ref.kind} ${ref.identity} in ${ref.path}.`
        : `${chosen.record.id} is already linked to ${ref.identity} (link ${link.id}). Nothing changed.`,
    };
  });
}

export interface UnlinkedInput extends CodeLinkOptions {
  /** Also list public/exported symbols with no link (opt-in, bounded). */
  symbols?: boolean;
  /** Maximum symbols returned (default 200, at most 10000). */
  limit?: number;
}

export interface UnlinkedResult {
  schema: typeof codeLinkSchema;
  /** Requirement records with no active code link. */
  requirements: { id: string; title: string }[];
  /** Present only with `symbols: true`. Public by a per-language rule (see `publicRule`). */
  symbols: SymbolSummary[] | null;
  symbolsTruncated: boolean;
  publicRule: string;
  graph: GraphSummary | null;
}

const publicKinds = new Set([
  "function",
  "method",
  "struct",
  "interface",
  "type",
  "class",
  "enum",
  "trait",
  "union",
]);
export async function unlinkedWork(
  input: UnlinkedInput = {},
): Promise<UnlinkedResult> {
  const root = await projectRoot(input.root);
  const limit = input.limit ?? 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000)
    throw new CodeLinkError(
      "invalid-input",
      "Limit must be an integer from 1 to 10000",
    );
  return withStore(root, false, input.writer, async (store) => {
    const records = planningRecords(store);
    const links = readLinks(store);
    const linked = new Set(links.map((l) => l.record));
    const requirements = records
      .filter(
        (r) => r.kind === "requirement" && !linked.has(r.id) && !r.conflictOf,
      )
      .map((r) => ({ id: r.id, title: r.name }));
    const publicRule =
      "Go: name starts with an upper-case letter (methods included); Rust: recorded visibility starts with `pub` (methods in `impl` blocks included); TypeScript/JavaScript: declaration text starts with `export`, plus methods of such an exported class in the same file whose text does not start with `private`, `protected` or `#`. Kinds: " +
      [...publicKinds].join(", ") +
      ". Test files and symbols in failed files are not listed.";
    if (!input.symbols)
      return {
        schema: codeLinkSchema,
        requirements,
        symbols: null,
        symbolsTruncated: false,
        publicRule,
        graph: null,
      };
    const { resolved, graph } = await resolveAll(root, links, records, input);
    const linkedIds = new Set(
      resolved.map((r) => r.current?.graphId ?? r.link.hint.graphId),
    );
    const store2 = openGraph(root);
    const symbols: SymbolSummary[] = [];
    let truncated = false;
    if (store2)
      try {
        graphStore.readCommandSnapshot(store2, () => {
          const view = graphView(store2, graph.failedFiles);
          const texts = new Map<string, string>();
          for (const s of graphStore.findSymbols(store2)) {
            if (!publicKinds.has(s.kind) || linkedIds.has(s.id)) continue;
            if (
              /(_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?)$/.test(
                s.file,
              )
            )
              continue;
            const data = (s.data ?? {}) as { visibility?: string };
            let isPublic = false;
            if (s.module === "go") isPublic = /^\p{Lu}/u.test(s.name);
            else if (s.module === "rust")
              isPublic =
                typeof data.visibility === "string" &&
                data.visibility.startsWith("pub");
            else if (s.module === "typescript") {
              if (!texts.has(s.file))
                texts.set(
                  s.file,
                  graphStore.fileSnapshot(store2, s.file)?.text ?? "",
                );
              const text = texts.get(s.file)!;
              const exported = (symbol: GraphSymbol) =>
                text.startsWith("export", symbol.range.start);
              isPublic = exported(s);
              const dot = s.identity.lastIndexOf(".");
              if (!isPublic && s.kind === "method" && dot > 0) {
                const owner = s.identity.slice(0, dot);
                isPublic =
                  !/^(private|protected)\b|^#/.test(
                    text.slice(s.range.start, s.range.start + 10),
                  ) &&
                  graphStore
                    .findSymbols(store2, { file: s.file, kind: "class" })
                    .some((c) => c.identity === owner && exported(c));
              }
            }
            if (!isPublic) continue;
            if (symbols.length >= limit) {
              truncated = true;
              break;
            }
            symbols.push(view.summarize(s));
          }
        });
      } finally {
        graphStore.close(store2);
      }
    symbols.sort((a, b) =>
      a.path < b.path
        ? -1
        : a.path > b.path
          ? 1
          : (a.line ?? 0) - (b.line ?? 0),
    );
    return {
      schema: codeLinkSchema,
      requirements,
      symbols,
      symbolsTruncated: truncated,
      publicRule,
      graph,
    };
  });
}
