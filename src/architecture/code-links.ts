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
  captureSymbols,
  chooseSymbols,
  kindWarning,
} from "./code-links-select.js";
import {
  planningRecords,
  projectRoot,
  linkById,
  readLinks,
  recordLinks,
  selectRecord,
  withStore,
  withWriteStore,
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
import {
  writeStoreCodeLink,
  writeStoreCodeLinks,
  type ArchitectureStore,
} from "./store.js";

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

/** A link ready to write, or the refusal a single add returns. */
type PreparedLink =
  | { ok: false; result: CreateCodeLinkResult }
  | {
      ok: true;
      key: string;
      value: Record<string, unknown>;
      record: ArchitectureEntity;
      symbol: Awaited<ReturnType<typeof chooseSymbol>>["symbol"] & object;
      ref: StoredCodeLink["symbol"];
      graph: GraphSummary | null;
      /** An active link from this record to this symbol already. */
      existing: string | null;
    };

const noLink = {
  link: null,
  matches: [],
  records: [],
  graph: null,
  warning: null,
};
const refused = (
  result: Omit<CreateCodeLinkResult, "schema" | keyof typeof noLink> &
    Partial<CreateCodeLinkResult>,
): PreparedLink => ({
  ok: false,
  result: { schema: codeLinkSchema, ...noLink, ...result },
});

/** Checks one record and selector as an add does, writing nothing. */
async function prepareLink(
  root: string,
  store: ArchitectureStore | null,
  records: ReturnType<typeof planningRecords>,
  input: CreateCodeLinkInput,
): Promise<PreparedLink> {
  const found = recordFor(records, input.record);
  return "refused" in found
    ? found.refused
    : prepareSymbolLink(root, store, found.record, input);
}

/** The record a link is for, or why there is none to link. */
function recordFor(
  records: ReturnType<typeof planningRecords>,
  name: string,
): { record: ArchitectureEntity } | { refused: PreparedLink } {
  const chosen = selectRecord(records, name);
  if (!chosen.ok)
    return {
      refused: refused({
        status: chosen.matches.length ? "record-ambiguous" : "record-not-found",
        records: chosen.matches.map((r) => ({ id: r.id, title: r.name })),
        message: chosen.matches.length
          ? `“${name}” names several planning records; use a record ID. Nothing was linked.`
          : `No planning record “${name}”. Create it with “plan add ${name} --title TEXT” (MCP: plan_versions, action plan). Nothing was linked.`,
      }),
    };
  // One of several definitions of a duplicated ID: a link to it would be
  // orphaned when an edit resolves the duplicate, so it is refused.
  const duplicate = chosen.record.conflictOf;
  if (duplicate) {
    const definitions: ArchitectureEntity[] = [];
    for (const r of records.each())
      if (r.conflictOf === duplicate) definitions.push(r);
    return {
      refused: refused({
        status: "record-ambiguous",
        records: definitions.map((r) => ({ id: r.id, title: r.name })),
        message: `${duplicate.slice(5)} has ${definitions.length} definitions; resolve the duplicate first (edit one to a new ID), then link. Nothing was linked.`,
      }),
    };
  }
  return { record: chosen.record };
}

/** Checks a selector for a known record as an add does, writing nothing. */
async function prepareSymbolLink(
  root: string,
  store: ArchitectureStore | null,
  record: ArchitectureEntity,
  input: CodeLinkOptions & { selector: string; note?: string | undefined },
): Promise<PreparedLink> {
  return (
    await prepareSymbolLinks(
      root,
      store,
      [{ record, selector: input.selector, note: input.note }],
      input,
    )
  )[0]!;
}

/** `prepareSymbolLink` of each pair: every selector answered by one graph
 * command (`chooseSymbols`) and every symbol chosen captured from one view
 * (`captureSymbols`), each pair's answer what it is alone. A symbol gone
 * from the graph since it was chosen fails them all, as it fails one. */
async function prepareSymbolLinks(
  root: string,
  store: ArchitectureStore | null,
  pairs: readonly {
    record: ArchitectureEntity;
    selector: string;
    note?: string | undefined;
  }[],
  options: CodeLinkOptions,
): Promise<PreparedLink[]> {
  const choices = await chooseSymbols(
    root,
    pairs.map((pair) => pair.selector),
    options,
  );
  const captured = captureSymbols(
    root,
    choices.flatMap((choice) => (choice.symbol ? [choice.symbol] : [])),
    choices[0]?.failedFiles ?? [],
    "linking",
  );
  let next = 0;
  return pairs.map((pair, i) => {
    const choice = choices[i]!;
    const graph = choice.graph;
    if (!choice.symbol)
      return refused({
        graph,
        status: choice.matches.length
          ? "ambiguous-selector"
          : "selector-not-found",
        matches: choice.matches,
        message: `${choice.message} Nothing was linked.`,
      });
    const chosen = { record: pair.record };
    const input = { ...options, note: pair.note };
    const symbol = choice.symbol;
    const { fingerprint, fileState, reason, ref, twins, text } =
      captured[next++]!;
    if (fileState !== "clean")
      return refused({
        graph,
        status: "failed-file",
        message: `File ${symbol.file} is ${fileState}${reason ? ` (${reason})` : ""}; links into code that did not parse cleanly are refused. Nothing was linked.`,
      });
    const value = {
      record: chosen.record.id,
      symbol: ref,
      fingerprint,
      hint: { line: symbol.line ?? 0, graphId: symbol.id },
      twins,
      created: input.writer ? input.writer.now() : new Date().toISOString(),
      refreshed: null,
      note: input.note ?? "",
      ...reviewedTextField(text),
      reviewedRecordHash: linkReviewHash(chosen.record),
    };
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
    const existing = recordLinks(store, chosen.record.id).find(
      (l) => l.hint.graphId === symbol.id,
    );
    return {
      ok: true,
      key,
      value,
      record: chosen.record,
      symbol,
      ref,
      graph,
      existing: existing?.id ?? null,
    };
  });
}

/** The answer for a prepared link once written (`changed`) or found. */
function linked(
  store: ArchitectureStore | null,
  prepared: Extract<PreparedLink, { ok: true }>,
  written: { id: string; changed: boolean },
): CreateCodeLinkResult {
  const { record, ref, symbol } = prepared;
  const link = linkById(store, written.id)!;
  const warning = kindWarning(record.id, record.kind, symbol);
  return {
    schema: codeLinkSchema,
    ...noLink,
    graph: prepared.graph,
    status: written.changed ? "created" : "already-linked",
    link,
    warning,
    message:
      (written.changed
        ? `Linked ${record.id} to ${ref.language} ${ref.kind} ${ref.identity} in ${ref.path}.`
        : `${record.id} is already linked to ${ref.identity} (link ${link.id}). Nothing changed.`) +
      (warning ? ` Warning: ${warning}` : ""),
  };
}

export async function createCodeLink(
  input: CreateCodeLinkInput,
): Promise<CreateCodeLinkResult> {
  const root = await projectRoot(input.root);
  return withWriteStore(root, input, async (store) => {
    const prepared = await prepareLink(
      root,
      store,
      planningRecords(store),
      input,
    );
    if (!prepared.ok) return prepared.result;
    const written = prepared.existing
      ? { id: prepared.existing, changed: false }
      : await writeStoreCodeLink(store!, prepared.key, prepared.value, true);
    return linked(store, prepared, written);
  });
}

/** The code links of records a plan change saves, checked as single adds
 * are against each record as the change leaves it. Ready links are written
 * by the caller in the plan's own transaction; any refusal is returned and
 * then nothing may be written. */
export async function prepareRecordCode(
  root: string,
  pairs: readonly { record: ArchitectureEntity; selector: string }[],
  options: CodeLinkOptions,
): Promise<{
  ready: { key: string; value: Record<string, unknown> }[];
  refused: { record: string; selector: string; message: string }[];
}> {
  const ready: { key: string; value: Record<string, unknown> }[] = [];
  const refused: { record: string; selector: string; message: string }[] = [];
  if (!pairs.length) return { ready, refused };
  await withStore(root, false, options.writer, async (store) => {
    const preparedAll = await prepareSymbolLinks(root, store, pairs, options);
    for (const [index, pair] of pairs.entries()) {
      const prepared = preparedAll[index]!;
      if (!prepared.ok)
        refused.push({
          record: pair.record.id,
          selector: pair.selector,
          message: prepared.result.message,
        });
      else if (!prepared.existing && !ready.some((r) => r.key === prepared.key))
        ready.push({ key: prepared.key, value: prepared.value });
    }
  });
  return { ready, refused };
}

/** Most links one batch add takes. */
export const linkBatchLimit = 50;

export interface CreateCodeLinksInput extends CodeLinkOptions {
  links: { record: string; selector: string; note?: string }[];
}
export interface CreateCodeLinksResult {
  schema: typeof codeLinkSchema;
  /** `created` when every pair was linked (or already was); `refused` when
   * any pair was refused, and then nothing was written. */
  status: "created" | "refused";
  /** One answer per pair, in order. In a refused batch the pairs that
   * would have been linked say `not-written`. */
  results: (Omit<CreateCodeLinkResult, "status"> & {
    status: CreateCodeLinkResult["status"] | "not-written";
    record: string;
    selector: string;
  })[];
  graph: GraphSummary | null;
  message: string;
}

/** Links several records to code at once: each pair is checked as a single
 * add is, and all are written in one transaction, or none. */
export async function createCodeLinks(
  input: CreateCodeLinksInput,
): Promise<CreateCodeLinksResult> {
  if (!input.links.length || input.links.length > linkBatchLimit)
    throw new CodeLinkError(
      "invalid-input",
      `A batch add takes 1 to ${linkBatchLimit} links.`,
    );
  const root = await projectRoot(input.root);
  return withWriteStore(root, input, async (store) => {
    const records = planningRecords(store);
    // Each pair's record first, then the selectors of those with one read
    // together (`prepareSymbolLinks`): each answer what it is alone.
    const found = input.links.map((pair) => recordFor(records, pair.record));
    const linkable = input.links.flatMap((pair, i) => {
      const at = found[i]!;
      return "record" in at ? [{ ...pair, record: at.record }] : [];
    });
    const symbolLinks = await prepareSymbolLinks(root, store, linkable, input);
    let next = 0;
    const prepared: PreparedLink[] = found.map((at) =>
      "refused" in at ? at.refused : symbolLinks[next++]!,
    );
    const graph =
      prepared.find((p) => p.ok)?.graph ??
      prepared.map((p) => (p.ok ? null : p.result.graph)).find(Boolean) ??
      null;
    const pairOf = (index: number) => ({
      record: input.links[index]!.record,
      selector: input.links[index]!.selector,
    });
    const failed = prepared.filter((p) => !p.ok).length;
    if (failed)
      return {
        schema: codeLinkSchema,
        status: "refused" as const,
        results: prepared.map((p, index) =>
          p.ok
            ? {
                schema: codeLinkSchema,
                ...noLink,
                graph: p.graph,
                status: "not-written" as const,
                message: `${p.record.id} to ${p.ref.identity} is valid but was not written: ${failed} other pair(s) were refused.`,
                ...pairOf(index),
              }
            : { ...p.result, ...pairOf(index) },
        ),
        graph,
        message: `${failed} of ${prepared.length} pair(s) were refused, so no link was written. Correct them and repeat the whole batch.`,
      };
    const ready = prepared as Extract<PreparedLink, { ok: true }>[];
    const toWrite = ready.filter((p) => !p.existing);
    const written = await writeStoreCodeLinks(
      store!,
      toWrite.map((p) => ({ key: p.key, value: p.value, onlyIfAbsent: true })),
    );
    const results = ready.map((p, index) => ({
      ...linked(
        store,
        p,
        p.existing
          ? { id: p.existing, changed: false }
          : written[toWrite.indexOf(p)]!,
      ),
      ...pairOf(index),
    }));
    const created = results.filter((r) => r.status === "created").length;
    return {
      schema: codeLinkSchema,
      status: "created" as const,
      results,
      graph,
      message: `Linked ${created} pair(s); ${results.length - created} already were.`,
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
