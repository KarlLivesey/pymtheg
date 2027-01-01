// SPDX-License-Identifier: MIT
/** Requirement creation and the remove/refresh link commands. */
import type { PlanKind } from "./schema.js";
import { ArchitectureConflict, retryableWhenStale } from "./import-merge.js";
import { newPlanItem } from "./planning.js";
import { reviewSourceDigest, sha } from "./code-links-fingerprint.js";
import { linkReviewHash } from "./plan-entity.js";
import { graphView, symbolReference } from "./code-links-graph.js";
import { openGraph } from "./stored-graph.js";
import { recordTwins, resolveAll } from "./code-links-resolve.js";
import {
  captureSymbol,
  chooseSymbol,
  kindWarning,
} from "./code-links-select.js";
import { architectureHead, withArchitectureAccess } from "./access.js";
import { savePlanItem } from "./plan-item.js";
import type { ArchitectureStore } from "./store.js";
import {
  findLink,
  linkById,
  lockError,
  planningRecords,
  projectRoot,
  readLinks,
  withCodeStore,
  withWriteStore,
} from "./code-links-store.js";
import {
  CodeLinkError,
  codeLinkSchema,
  type CodeFingerprint,
  type CodeLinkOptions,
  type CodeSymbolRef,
  type ResolvedCodeLink,
  type StoredCodeLink,
  type SymbolSummary,
  reviewedTextField,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";
import { storeCodeLinkRows, writeStoreCodeLink } from "./store.js";

export interface CreateRequirementInput extends CodeLinkOptions {
  /** Record ID, e.g. `R1` (stored as `plan:R1`). */
  id: string;
  /** D22: the trust answer for a project this write initialises. */
  trust?: import("../shared/config.js").TrustAnswer;
  title: string;
  text?: string;
  /** Planning kind; default `requirement`. */
  kind?: PlanKind;
  owner?: string;
  /** Who saves, shown with the revision and told of on Home. */
  source: string;
}

export interface CreateRequirementResult {
  schema: typeof codeLinkSchema;
  status: "created";
  record: { id: string; title: string; kind: string; document: string };
  checkpoint: string;
}

/** A refused save as the link commands tell it. */
function refusedSave(error: unknown): never {
  const mapped = lockError(error);
  if (mapped !== error) throw mapped;
  if (error instanceof ArchitectureConflict)
    throw retryableWhenStale(
      new CodeLinkError("record-conflict", error.message),
      error,
    );
  throw error;
}

/** Creates a planning record through the same save Studio uses (a new checkpoint
 * of `architecture/plan.json`), so IDs, history and integrity rules are shared. */
export async function createRequirement(
  input: CreateRequirementInput,
): Promise<CreateRequirementResult> {
  const root = await projectRoot(input.root);
  const item = {
    ...newPlanItem(input.id.replace(/^plan:/, "")),
    kind: input.kind ?? "requirement",
    title: input.title,
    detail: input.text ?? "",
    owner: input.owner ?? "unassigned",
  };
  const saved = await withArchitectureAccess(
    root,
    undefined,
    async (plan) => {
      // The current revision ID only: no index is built for it.
      const revision = (await architectureHead(plan)) ?? "";
      return savePlanItem(
        plan,
        {
          revision,
          item,
          label: `Add ${item.kind} ${item.id}`,
          source: input.source,
        },
        input.signal ?? new AbortController().signal,
      ).catch(refusedSave);
    },
    // D22: the answer recorded when this write initialises the project, which
    // it does only once the item has validated and is being saved.
    { initialize: true, answer: input.trust },
  );
  return {
    schema: codeLinkSchema,
    status: "created",
    record: {
      id: "plan:" + item.id,
      title: item.title,
      kind: item.kind,
      document: saved.document,
    },
    checkpoint: saved.id,
  };
}

/** The record's current content hash, recorded as reviewed with the link. */
const recordHash = (store: ArchitectureStore, record: string) => {
  const current = planningRecords(store).get(record);
  return current === undefined
    ? {}
    : { reviewedRecordHash: linkReviewHash(current) };
};

export interface CodeLinkIdInput extends CodeLinkOptions {
  /** Link UUID, or a unique prefix of at least 8 characters. */
  link: string;
}

/** What a link targets as stored (symbol and fingerprint), so a caller can
 * say which target it showed; a refresh or retarget changes it. */
export const linkTargetDigest = (link: StoredCodeLink): string =>
  sha(JSON.stringify({ symbol: link.symbol, fingerprint: link.fingerprint }));

export interface RemoveCodeLinkInput extends CodeLinkIdInput {
  /** `linkTargetDigest` as the caller showed the link: the removal is
   * refused, removing nothing, when the link has changed since. */
  expectedTarget?: string;
}

export interface RemoveCodeLinkResult {
  schema: typeof codeLinkSchema;
  status: "removed";
  link: StoredCodeLink;
}

export async function removeCodeLink(
  input: RemoveCodeLinkInput,
): Promise<RemoveCodeLinkResult> {
  const root = await projectRoot(input.root);
  // Read and removed under the design lock the write holds.
  return withWriteStore(root, input, async (store) => {
    const link = findLink(readLinks(store), input.link);
    if (
      input.expectedTarget !== undefined &&
      linkTargetDigest(link) !== input.expectedTarget
    )
      throw new CodeLinkError(
        "link-changed",
        "The link changed since you opened it; nothing was removed.",
      );
    const row = storeCodeLinkRows(store!).find((r) => r.id === link.id)!;
    await writeStoreCodeLink(store!, row.key, null);
    return {
      schema: codeLinkSchema,
      status: "removed" as const,
      link: { ...link, removed: true },
    };
  });
}

/** Puts a link back as it was `before` a refresh, if it is still as that
 * left it (`after`). The refresh stays in the history, with this after it. */
export async function restoreCodeLink(
  input: CodeLinkOptions & { before: StoredCodeLink; after: StoredCodeLink },
): Promise<void> {
  const root = await projectRoot(input.root);
  await withWriteStore(root, input, async (store) => {
    const { before, after } = input;
    const now = linkById(store, after.id);
    if (!now || now.removed || JSON.stringify(now) !== JSON.stringify(after))
      throw new CodeLinkError(
        "link-changed",
        "The link was changed or removed since.",
      );
    const row = storeCodeLinkRows(store!).find((r) => r.id === after.id)!;
    await writeStoreCodeLink(store!, row.key, {
      ...before,
      id: undefined,
      removed: undefined,
    });
  });
}

export interface RefreshCodeLinkInput extends CodeLinkIdInput {
  /** Accept only the declaration read by the reviewer. */
  expectedSource?: string;
  /** Accept only for the planning record the reviewer read: its
   * `contentHash`. */
  expectedRecord?: string;
  /** Explicitly re-target the link to this selector's symbol (for example after
   * a rename), whatever the link's state. Same link ID and history. */
  to?: string;
  /** `linkTargetDigest` as the caller showed the link: the refresh is
   * refused, recording nothing, when the link has changed since. */
  expectedTarget?: string;
}

export interface RefreshCodeLinkResult {
  schema: typeof codeLinkSchema;
  status: "refreshed" | "unchanged" | "refused";
  before: ResolvedCodeLink;
  link: StoredCodeLink;
  /** With `to`: the symbols an ambiguous selector matched (nothing changed). */
  matches: SymbolSummary[];
  /** With `to`: the record is a planned code item of a kind the new symbol
   * cannot carry (the link is still retargeted). */
  warning?: string | null;
  message: string;
}

/** Explicitly accepts the current symbol (after review) for an ok, changed or
 * moved link: re-records fingerprint, path and hint. Same link ID. Missing and
 * unverifiable links are refused unless `to` names the symbol to relink to. */
export async function refreshCodeLink(
  given: RefreshCodeLinkInput,
): Promise<RefreshCodeLinkResult> {
  const root = await projectRoot(given.root);
  return withCodeStore(root, given, async (store, input) => {
    const link = findLink(readLinks(store), input.link);
    if (
      input.expectedTarget !== undefined &&
      linkTargetDigest(link) !== input.expectedTarget
    )
      throw new CodeLinkError(
        "link-changed",
        "The link changed since you opened it; nothing was accepted.",
      );
    const records = planningRecords(store);
    const record = records.get(link.record);
    if (
      input.expectedRecord !== undefined &&
      input.expectedRecord !== record?.contentHash
    )
      throw new CodeLinkError(
        "link-changed",
        "The record changed since you opened it. Read it again before accepting its code; nothing was accepted.",
      );
    const { resolved } = await resolveAll(root, [link], records, input);
    const before = resolved[0]!;
    if (input.to !== undefined)
      return relink(root, store!, link, before, input.to, input);
    if (
      !before.current ||
      before.state === "missing" ||
      before.state === "unverifiable"
    )
      return {
        schema: codeLinkSchema,
        status: "refused" as const,
        before,
        link,
        matches: [],
        message: `Link ${link.id} is ${before.state}; only ok, changed or moved links can be refreshed without \`to\`. ${before.message} To relink, refresh with to set to the intended symbol.`,
      };
    const graph = openGraph(root)!;
    let fingerprint: CodeFingerprint,
      ref: CodeSymbolRef,
      twins: StoredCodeLink["twins"],
      text: string;
    try {
      ({ fingerprint, ref, twins, text } = graphStore.readCommandSnapshot(
        graph,
        () => {
          const s = graphStore.getSymbol(graph, before.current!.graphId);
          if (!s)
            throw new CodeLinkError(
              "graph-changed",
              "Graph changed while refreshing; retry.",
            );
          const view = graphView(graph, []);
          return {
            ref: symbolReference(view, s),
            fingerprint: view.fingerprint(s),
            twins: recordTwins(view, s),
            text: view.text(s),
          };
        },
      ));
    } finally {
      graphStore.close(graph);
    }
    // Check the same snapshot that supplies the text and fingerprint we save.
    if (
      input.expectedSource !== undefined &&
      input.expectedSource !==
        reviewSourceDigest(before.current.graphId, text, fingerprint.attributes)
    )
      throw new CodeLinkError(
        "link-changed",
        "The code changed again. Review the latest change before accepting it.",
      );
    // A link made before a field was recorded (e.g. its sibling count) is
    // brought up to date even when its code is unchanged.
    if (
      before.state === "ok" &&
      JSON.stringify(fingerprint) === JSON.stringify(link.fingerprint) &&
      JSON.stringify(ref) === JSON.stringify(link.symbol) &&
      JSON.stringify(twins) === JSON.stringify(link.twins) &&
      link.reviewedText === reviewedTextField(text).reviewedText &&
      !before.recordChanged &&
      link.reviewedRecordHash !== undefined
    )
      return {
        schema: codeLinkSchema,
        status: "unchanged" as const,
        before,
        link,
        matches: [],
        message: "Link is already up to date.",
      };
    // Confirming a move must not make a second active link from this
    // record to a symbol another of its links already names.
    const twin = twinLink(store!, link, before.current.graphId, ref);
    if (twin)
      return {
        schema: codeLinkSchema,
        status: "refused" as const,
        before,
        link,
        matches: [],
        message: `${link.record} is already linked to ${ref.identity} by link ${twin.id}. Nothing was changed; remove one of the two links.`,
      };
    const row = storeCodeLinkRows(store!).find((r) => r.id === link.id)!;
    // Pair a receipt hash with its actual body, not the link selected before
    // the asynchronous graph sync (another writer may have refreshed it).
    const stored = JSON.parse(row.body) as Omit<
      StoredCodeLink,
      "id" | "removed"
    >;
    await writeStoreCodeLink(store!, row.key, {
      ...stored,
      pathHistory: { ...stored.pathHistory, [sha(row.body)]: stored.symbol },
      symbol: ref,
      fingerprint,
      twins,
      reviewedText: undefined,
      ...reviewedTextField(text),
      ...recordHash(store!, link.record),
      hint: { line: before.current.line ?? 0, graphId: before.current.graphId },
      refreshed: input.writer ? input.writer.now() : new Date().toISOString(),
    });
    return {
      schema: codeLinkSchema,
      status: "refreshed" as const,
      before,
      link: readLinks(store).find((l) => l.id === link.id)!,
      matches: [],
      message: `Link ${link.id} now records ${ref.identity} in ${ref.path} as reviewed.`,
    };
  });
}

/** Another active link from `link`'s record to the symbol with this graph
 * ID or stored reference, if there is one. */
function twinLink(
  store: ArchitectureStore,
  link: StoredCodeLink,
  graphId: string,
  ref: CodeSymbolRef,
) {
  const symbol = JSON.stringify(ref);
  return readLinks(store).find(
    (l) =>
      l.id !== link.id &&
      l.record === link.record &&
      (l.hint.graphId === graphId || JSON.stringify(l.symbol) === symbol),
  );
}

/** Re-targets one link to the symbol its caller chose. Same row, ID and history. */
async function relink(
  root: string,
  store: ArchitectureStore,
  link: StoredCodeLink,
  before: ResolvedCodeLink,
  selector: string,
  options: CodeLinkOptions,
): Promise<RefreshCodeLinkResult> {
  const refused = (message: string, matches: SymbolSummary[] = []) => ({
    schema: codeLinkSchema,
    status: "refused" as const,
    before,
    link,
    matches,
    message: `${message} Nothing was changed.`,
  });
  // resolveAll has just synced the graph (unless the caller chose noSync).
  const choice = await chooseSymbol(root, selector, {
    ...options,
    noSync: true,
  });
  if (!choice.symbol) return refused(choice.message, choice.matches);
  const symbol = choice.symbol;
  const captured = captureSymbol(root, symbol, choice.failedFiles, "relinking");
  if (captured.fileState !== "clean")
    return refused(
      `File ${symbol.file} is ${captured.fileState}${captured.reason ? ` (${captured.reason})` : ""}; links into code that did not parse cleanly are refused.`,
    );
  const twin = twinLink(store, link, symbol.id, captured.ref);
  if (twin)
    return refused(
      `${link.record} is already linked to ${captured.ref.identity} by link ${twin.id}.`,
    );
  const row = storeCodeLinkRows(store).find((r) => r.id === link.id)!;
  const stored = JSON.parse(row.body) as Omit<StoredCodeLink, "id" | "removed">;
  await writeStoreCodeLink(store, row.key, {
    ...stored,
    pathHistory: { ...stored.pathHistory, [sha(row.body)]: stored.symbol },
    symbol: captured.ref,
    fingerprint: captured.fingerprint,
    twins: captured.twins,
    reviewedText: undefined,
    ...reviewedTextField(captured.text),
    ...recordHash(store, link.record),
    hint: { line: symbol.line ?? 0, graphId: symbol.id },
    refreshed: options.writer ? options.writer.now() : new Date().toISOString(),
  });
  const warning = kindWarning(
    link.record,
    planningRecords(store).get(link.record)?.kind,
    symbol,
  );
  return {
    schema: codeLinkSchema,
    status: "refreshed",
    before,
    link: readLinks(store).find((l) => l.id === link.id)!,
    matches: [],
    warning,
    message:
      `Link ${link.id} now records ${captured.ref.identity} in ${captured.ref.path} as reviewed (it recorded ${link.symbol.identity}).` +
      (warning ? ` Warning: ${warning}` : ""),
  };
}
