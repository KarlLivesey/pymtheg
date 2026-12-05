// SPDX-License-Identifier: MIT
/** Requirement creation and the remove/refresh link commands. */
import { ArchitectureConflict } from "./import-merge.js";
import { newPlanItem } from "./planning.js";
import { sha } from "./code-links-fingerprint.js";
import {
  graphView,
  openGraph,
  selectSymbol,
  symbolReference,
} from "./code-links-graph.js";
import { recordTwins, resolveAll } from "./code-links-resolve.js";
import {
  findLink,
  lockError,
  planningRecords,
  projectRoot,
  readLinks,
  withStore,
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
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";
import { storeCodeLinkRows, writeStoreCodeLink } from "./store.js";

export interface CreateRequirementInput extends CodeLinkOptions {
  /** Record ID, e.g. `R1` (stored as `plan:R1`). */
  id: string;
  /** D22: the trust answer for a project this write initialises. */
  trust?: import("../shared/config.js").ProjectTrust;
  title: string;
  text?: string;
  /** Planning kind; default `requirement`. */
  kind?:
    | "requirement"
    | "decision"
    | "component"
    | "risk"
    | "milestone"
    | "test";
  owner?: string;
}

export interface CreateRequirementResult {
  schema: typeof codeLinkSchema;
  status: "created";
  record: { id: string; title: string; kind: string; document: string };
  checkpoint: string;
}

/** Creates a planning record through the same path Studio uses (a new checkpoint
 * of `architecture/plan.json`), so IDs, history and integrity rules are shared. */
export async function createRequirement(
  input: CreateRequirementInput,
): Promise<CreateRequirementResult> {
  const root = await projectRoot(input.root);
  const studio = await import("../studio/service.js");
  const service = studio.createStudioService(root);
  service.initializeOnFirstWrite = true;
  // D22: the answer recorded when this write initialises the project, which
  // it does only once the item has validated and is being saved.
  service.firstWriteTrust = input.trust;
  try {
    const head = (await studio.architectureOverview(service))?.index?.id ?? "";
    const item = {
      ...newPlanItem(input.id.replace(/^plan:/, "")),
      kind: input.kind ?? "requirement",
      title: input.title,
      detail: input.text ?? "",
      owner: input.owner ?? "unassigned",
    };
    let saved: { id: string };
    try {
      saved = await studio.savePlanItem(
        service,
        head,
        item,
        `Add ${item.kind} ${item.id}`,
        input.signal ?? new AbortController().signal,
      );
    } catch (error) {
      const mapped = lockError(error);
      if (mapped !== error) throw mapped;
      if (error instanceof ArchitectureConflict)
        throw new CodeLinkError("record-conflict", (error as Error).message);
      throw error;
    }
    return {
      schema: codeLinkSchema,
      status: "created",
      record: {
        id: "plan:" + item.id,
        title: item.title,
        kind: item.kind,
        document: "architecture/plan.json",
      },
      checkpoint: saved.id,
    };
  } finally {
    await studio.close(service);
  }
}

export interface CodeLinkIdInput extends CodeLinkOptions {
  /** Link UUID, or a unique prefix of at least 8 characters. */
  link: string;
}

export interface RemoveCodeLinkResult {
  schema: typeof codeLinkSchema;
  status: "removed";
  link: StoredCodeLink;
}

export async function removeCodeLink(
  input: CodeLinkIdInput,
): Promise<RemoveCodeLinkResult> {
  const root = await projectRoot(input.root);
  return withStore(root, true, input.writer, (store) => {
    const link = findLink(readLinks(store), input.link);
    const row = storeCodeLinkRows(store!).find((r) => r.id === link.id)!;
    writeStoreCodeLink(store!, row.key, null);
    return {
      schema: codeLinkSchema,
      status: "removed" as const,
      link: { ...link, removed: true },
    };
  });
}

export interface RefreshCodeLinkInput extends CodeLinkIdInput {
  /** Retarget the link to the symbol this `graph symbol` selector chooses
   * (e.g. a suggestion's `symbol:` ID), whatever the link's state. */
  selector?: string;
}

export interface RefreshCodeLinkResult {
  schema: typeof codeLinkSchema;
  status: "refreshed" | "unchanged" | "refused";
  before: ResolvedCodeLink;
  link: StoredCodeLink;
  /** A selector that chose no single symbol: the graph's matches. */
  matches?: SymbolSummary[];
  message: string;
}

/** Explicitly accepts the current symbol (after review) for an ok, changed or
 * moved link: re-records fingerprint, path and hint. Same link ID. Missing,
 * ambiguous and unverifiable links are refused unless `selector` names the
 * intended symbol, which the link then records (one call, same ID, history
 * kept). */
export async function refreshCodeLink(
  input: RefreshCodeLinkInput,
): Promise<RefreshCodeLinkResult> {
  const root = await projectRoot(input.root);
  return withStore(root, true, input.writer, async (store) => {
    const link = findLink(readLinks(store), input.link);
    const { resolved } = await resolveAll(
      root,
      [link],
      planningRecords(store),
      input,
    );
    const before = resolved[0]!;
    let targetId = before.current?.graphId ?? null;
    let hintLine = before.current?.line ?? 0;
    if (input.selector !== undefined) {
      // The resolve above synced the graph; select from that same graph.
      const selected = await selectSymbol(
        root,
        input.selector,
        true,
        input.signal,
      );
      const refused = (message: string, matches: SymbolSummary[] = []) => ({
        schema: codeLinkSchema,
        status: "refused" as const,
        before,
        link,
        matches,
        message: `${message} Link ${link.id} is unchanged.`,
      });
      if (!selected.symbol) return refused(selected.message, selected.matches);
      const target = selected.symbol;
      const other = readLinks(store).find(
        (l) =>
          l.id !== link.id &&
          l.record === link.record &&
          l.hint.graphId === target.id,
      );
      if (other)
        return refused(
          `${link.record} is already linked to ${target.identity} by link ${other.id}; remove one of them instead.`,
        );
      const graph = openGraph(root)!;
      let fileState: { status: string; reason: string } | null;
      try {
        fileState = graphStore.readCommandSnapshot(graph, () =>
          graphView(graph, selected.graph.failedFiles).fileStatus(target.file),
        );
      } finally {
        graphStore.close(graph);
      }
      if (fileState?.status !== "clean")
        return refused(
          `File ${target.file} is ${fileState?.status ?? "missing"}${fileState?.reason ? ` (${fileState.reason})` : ""}; links into code that did not parse cleanly are refused.`,
        );
      targetId = target.id;
      hintLine = target.line ?? 0;
    } else if (
      !before.current ||
      before.state === "missing" ||
      before.state === "unverifiable"
    )
      return {
        schema: codeLinkSchema,
        status: "refused" as const,
        before,
        link,
        message: `Link ${link.id} is ${before.state}; only ok, changed or moved links can be refreshed without naming the intended symbol (selector). ${before.message}`,
      };
    const graph = openGraph(root)!;
    let fingerprint: CodeFingerprint,
      ref: CodeSymbolRef,
      twins: StoredCodeLink["twins"];
    try {
      ({ fingerprint, ref, twins } = graphStore.readCommandSnapshot(
        graph,
        () => {
          const s = graphStore.getSymbol(graph, targetId!);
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
          };
        },
      ));
    } finally {
      graphStore.close(graph);
    }
    if (
      before.state === "ok" &&
      targetId === before.current?.graphId &&
      JSON.stringify(twins) === JSON.stringify(link.twins)
    )
      return {
        schema: codeLinkSchema,
        status: "unchanged" as const,
        before,
        link,
        message: "Link is already up to date.",
      };
    const row = storeCodeLinkRows(store!).find((r) => r.id === link.id)!;
    // Pair a receipt hash with its actual body, not the link selected before
    // the asynchronous graph sync (another writer may have refreshed it).
    const stored = JSON.parse(row.body) as Omit<
      StoredCodeLink,
      "id" | "removed"
    >;
    writeStoreCodeLink(store!, row.key, {
      ...stored,
      pathHistory: { ...stored.pathHistory, [sha(row.body)]: stored.symbol },
      symbol: ref,
      fingerprint,
      twins,
      hint: { line: hintLine, graphId: targetId! },
      refreshed: input.writer ? input.writer.now() : new Date().toISOString(),
    });
    return {
      schema: codeLinkSchema,
      status: "refreshed" as const,
      before,
      link: readLinks(store).find((l) => l.id === link.id)!,
      message: `Link ${link.id} now records ${ref.identity} in ${ref.path} as reviewed.`,
    };
  });
}
