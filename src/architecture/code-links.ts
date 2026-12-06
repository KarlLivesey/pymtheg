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
import type { ArchitectureEntity } from "./schema.js";
import { graphView, openGraph } from "./code-links-graph.js";
import { plannedItems, type PlannedItem } from "./code-links-planned.js";
import { resolveAll } from "./code-links-resolve.js";
import { linkReviewHash } from "./plan-entity.js";
import {
  captureSymbol,
  chooseSymbol,
  kindWarning,
} from "./code-links-select.js";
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
  type CodeLinkOptions,
  type GraphSummary,
  type StoredCodeLink,
  type SymbolSummary,
  reviewedTextField,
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
  linkCandidates,
  type LinkCandidatesInput,
  type LinkCandidatesResult,
} from "./code-links-candidates.js";
export {
  createRequirement,
  refreshCodeLink,
  removeCodeLink,
  linkTargetDigest,
  type CodeLinkIdInput,
  type CreateRequirementInput,
  type CreateRequirementResult,
  type RefreshCodeLinkInput,
  type RefreshCodeLinkResult,
  type RemoveCodeLinkResult,
} from "./code-links-edit.js";
export {
  checkCodeLinks,
  codeLinkDifference,
  codeLinkHistory,
  failsCheck,
  listCodeLinks,
  requirementsFor,
  type CheckCodeLinksInput,
  type CheckCodeLinksResult,
  type CodeLinkDifferenceInput,
  type CodeLinkDifferenceResult,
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
  /** The record is a planned code item of a kind the symbol cannot carry
   * (the link is still made). */
  warning: string | null;
  message: string;
}

export async function createCodeLink(
  input: CreateCodeLinkInput,
): Promise<CreateCodeLinkResult> {
  const root = await projectRoot(input.root);
  return withStore(root, true, input.writer, async (store) => {
    const records = planningRecords(store);
    const chosen = selectRecord(records, input.record);
    const empty = {
      link: null,
      matches: [],
      records: [],
      graph: null,
      warning: null,
    };
    if (!chosen.ok)
      return {
        schema: codeLinkSchema,
        ...empty,
        status: chosen.matches.length ? "record-ambiguous" : "record-not-found",
        records: chosen.matches.map((r) => ({ id: r.id, title: r.name })),
        message: chosen.matches.length
          ? `“${input.record}” names several planning records; use a record ID. Nothing was linked.`
          : `No planning record “${input.record}”. Create it with “plan add ${input.record} --title TEXT” (MCP: plan_versions, action plan). Nothing was linked.`,
      };
    // One of several definitions of a duplicated ID: a link to it would be
    // orphaned when an edit resolves the duplicate, so it is refused.
    const duplicate = chosen.record.conflictOf;
    if (duplicate) {
      const definitions: ArchitectureEntity[] = [];
      for (const r of records.each())
        if (r.conflictOf === duplicate) definitions.push(r);
      return {
        schema: codeLinkSchema,
        ...empty,
        status: "record-ambiguous",
        records: definitions.map((r) => ({ id: r.id, title: r.name })),
        message: `${duplicate.slice(5)} has ${definitions.length} definitions; resolve the duplicate first (edit one to a new ID), then link. Nothing was linked.`,
      };
    }
    const choice = await chooseSymbol(root, input.selector, input);
    const graph = choice.graph;
    if (!choice.symbol)
      return {
        schema: codeLinkSchema,
        ...empty,
        graph,
        status: choice.matches.length
          ? "ambiguous-selector"
          : "selector-not-found",
        matches: choice.matches,
        message: `${choice.message} Nothing was linked.`,
      };
    const symbol = choice.symbol;
    const { fingerprint, fileState, reason, ref, twins, text } = captureSymbol(
      root,
      symbol,
      choice.failedFiles,
      "linking",
    );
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
      ...reviewedTextField(text),
      reviewedRecordHash: linkReviewHash(chosen.record),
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
      : await writeStoreCodeLink(store!, key, value, true);
    const link = readLinks(store).find((l) => l.id === written.id)!;
    const warning = kindWarning(chosen.record.id, chosen.record.kind, symbol);
    return {
      schema: codeLinkSchema,
      ...empty,
      graph,
      status: written.changed ? "created" : "already-linked",
      link,
      warning,
      message:
        (written.changed
          ? `Linked ${chosen.record.id} to ${ref.language} ${ref.kind} ${ref.identity} in ${ref.path}.`
          : `${chosen.record.id} is already linked to ${ref.identity} (link ${link.id}). Nothing changed.`) +
        (warning ? ` Warning: ${warning}` : ""),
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
  /** Planned code items (module, type, function… records) with no active
   * code link, each with symbols that could be it (never applied). */
  planned: PlannedItem[];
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
    // Requirement records streamed by kind (the rows, when current).
    const requirements: { id: string; title: string }[] = [];
    for (const r of records.each(new Set(["requirement"])))
      if (!linked.has(r.id) && !r.conflictOf)
        requirements.push({ id: r.id, title: r.name });
    const fromPlan = await plannedItems(root, records, linked, input, store);
    const publicRule =
      "Go: name starts with an upper-case letter (methods included); Rust: recorded visibility starts with `pub` (methods in `impl` blocks included); TypeScript/JavaScript: declaration text starts with `export`, plus methods of such an exported class in the same file whose text does not start with `private`, `protected` or `#`. Kinds: " +
      [...publicKinds].join(", ") +
      ". Test files and symbols in failed files are not listed.";
    if (!input.symbols)
      return {
        schema: codeLinkSchema,
        requirements,
        planned: fromPlan.planned,
        symbols: null,
        symbolsTruncated: false,
        publicRule,
        graph: fromPlan.graph,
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
      planned: fromPlan.planned,
      symbols,
      symbolsTruncated: truncated,
      publicRule,
      graph,
    };
  });
}
