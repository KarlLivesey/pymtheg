// SPDX-License-Identifier: MIT
// Read-only architecture queries for Studio: revisions and versions, records
// and documents, search, open work, planning impact, exports and comparison.
import { workPage } from "../architecture/work-page.js";
import { createHash } from "node:crypto";
import { evidenceHistory, evidenceTargets } from "./evidence-history.js";
import { keptCodeAttention } from "./code-attention.js";
import {
  designBoundary,
  privateConflictText,
} from "../architecture/design-local.js";
import { storeConflicts } from "../architecture/design-next.js";
import {
  attachmentState,
  readAttachmentPage,
  revisionAttachments,
  selectAttachment,
} from "../architecture/attachments.js";
import type { ArchitectureStore } from "../architecture/store.js";
import type { BranchState } from "../architecture/store-revisions.js";
import { setImmediate as yieldToCoordinator } from "node:timers/promises";
import {
  sourceRegistry,
  sourceRegistryPath,
} from "../architecture/import-merge.js";
import { fieldChanges, changedText } from "../architecture/diff.js";
import {
  everyIssue,
  workIssues,
  type WorkIssue,
  type WorkItem,
  authoredDocuments,
} from "../architecture/work.js";
import {
  architectureDetail,
  recordImpact,
  compareArchitecture as compareRevisions,
} from "../architecture/model.js";
import {
  planSchema,
  type ArchitectureDocument,
  type FrozenEdge,
  type FrozenIndex,
} from "../architecture/schema.js";
import {
  entitiesInIndexOrder,
  planningRecordsFor,
  type PlanningRecords,
} from "../architecture/plan-entities.js";
import { jsonReadable } from "../architecture/plan-rows.js";
import type { SourceCatalogue } from "../architecture/source-contracts.js";
import { sourcePlanningIssues } from "../architecture/source-work.js";
import { noSuchRecord } from "../architecture/no-such-record.js";
import { StudioError } from "./errors.js";
import { settledByStatus } from "../architecture/plan-progress.js";
import { planQuestionAnswers } from "../architecture/plan-versions-store.js";
import { loadDesignTextForRead } from "../architecture/design-read.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import {
  sourceAttention,
  type DesignsRead,
} from "./service-source-attention.js";
import * as architectureAccess from "../architecture/access.js";
import { keptView, overviewSummary } from "./service-revision-index.js";
import type { ArchitectureView } from "../architecture/view.js";
import {
  exportStoreBundle,
  readStoreDocument,
  readStoreDraft,
  readStoreIndexKeptAsync,
  readStoreRevisionView,
  readStoreRowsView,
  readStoreViewAsync,
  searchStorePage,
  UnknownArchitectureRevision,
  storeActiveRevisionId,
  storeIndexHeader,
  storeBranchCounts,
  storeBranchesAmong,
  storeBranchOf,
  storeBranchPage,
  storeChildCount,
  storeDocumentPaths,
  storeHasDocument,
  storeHasRevision,
  storeRevisionsById,
  storeReviewHistory,
  storeRevisionPage,
  storeWithdrawalHistory,
} from "../architecture/store.js";

/** Revisions the overview sends at once; older ones come a page at a time. */
const overviewRevisionPage = 100;
/** Separate branches listed at once in each group; counts are exact. */
const overviewBranchPage = 50;
const emptyBranches = {
  counts: { unreviewed: 0, unknown: 0, reviewed: 0 },
  unreviewed: [],
  unknown: [],
};

/** Marks each revision that is a separate branch, from one store query. */
function withBranches<T extends { id: string }>(
  store: ArchitectureStore,
  revisions: T[],
) {
  const branches = new Map(
    storeBranchesAmong(
      store,
      revisions.map((r) => r.id),
    ).map((b) => [b.id, { reviewed: b.reviewed, lineage: b.lineage }]),
  );
  return revisions.map((r) =>
    branches.has(r.id) ? { ...r, branch: branches.get(r.id)! } : r,
  );
}

/** The newest revisions, those the view names, and the branch summary. */
function overviewRevisions(
  store: ArchitectureStore,
  active: string | null,
  displayed: string | null,
) {
  const page = storeRevisionPage(store, 0, overviewRevisionPage);
  const named = storeRevisionsById(
    store,
    [active, displayed].filter((id): id is string => !!id),
  );
  const parent = named.find((r) => r.id === displayed)?.parentId;
  const all = [...page.items];
  for (const r of [
    ...named,
    ...(parent ? storeRevisionsById(store, [parent]) : []),
  ])
    if (!all.some((x) => x.id === r.id)) all.push(r);
  return {
    revisions: withBranches(store, all),
    revisionTotal: page.total,
    revisionNextOffset:
      page.items.length < page.total ? page.items.length : null,
    branches: {
      counts: storeBranchCounts(store),
      unreviewed: storeBranchPage(store, "unreviewed", 0, overviewBranchPage)
        .items,
      unknown: storeBranchPage(store, "unknown", 0, overviewBranchPage).items,
    },
    displayedBranch: displayed ? storeBranchOf(store, displayed) : null,
    childCount: displayed ? storeChildCount(store, displayed) : 0,
  };
}

/** The current revision's ID, read without building its index. */
/** The planning records of `index` that link to a source contract, in
 * index order, each with its plan item. A plan document is read only when
 * one of its records has such a link. */
function* sourceLinkedPlans(
  store: ArchitectureStore,
  index: ArchitectureView,
  records: PlanningRecords,
  only?: string,
) {
  // Only the edges to a source and the records they come from are made.
  const linked = new Set<string>();
  for (const e of index.edgesWithTargetPrefix("source:"))
    if (e.from.startsWith("plan:") && (only ?? e.from) === e.from)
      linked.add(e.from);
  if (!linked.size) return;
  const documents = new Map<string, ReturnType<typeof planSchema.parse>>();
  // The linked records by their IDs; every planning record when one of
  // those IDs is one SQLite would store otherwise (a lone surrogate).
  const candidates = [...linked].every(jsonReadable)
    ? index.entitiesWithIds(linked)
    : entitiesInIndexOrder(index, records);
  for (const entity of candidates) {
    if (!entity.planning || !linked.has(entity.id)) continue;
    let document = documents.get(entity.document);
    if (!document) {
      document = planSchema.parse(
        JSON.parse(readStoreDocument(store, index.id, entity.document).text),
      );
      documents.set(entity.document, document);
    }
    const record =
      typeof entity.pointer[1] === "number"
        ? document.items[entity.pointer[1]]
        : undefined;
    if (record?.links.some((l) => l.target.startsWith("source:")))
      yield { entity, record };
  }
}

/** The planning records of the revision `index` shows: the rows when it is
 * the active revision and they are current. Read them before the next
 * await, since a changed snapshot reopens the reader. */
export async function architecturePlanningRecords(
  architecture: ArchitectureAccess,
  index: FrozenIndex | ArchitectureView,
) {
  return planningRecordsFor(await architectureAccess.open(architecture), index);
}
/** The view of `revision` (the active one by default), or null when there
 * is no such revision or no architecture. */
export async function architectureView(
  architecture: ArchitectureAccess,
  revision?: string,
) {
  const store = await architectureAccess.open(architecture);
  // An empty revision is the active one, as an omitted one is.
  return store ? readStoreViewAsync(store, revision || undefined) : null;
}
/** The overview of `revision` (the active one when omitted). With
 * `summary`, `index` comes without its records and relationships, and
 * `summary` counts them: read from the revision's kept view (the rows' view
 * of the active revision while they are current), so no read holds every
 * record, and the record pages that follow read the same view. */
export async function architectureOverview(
  architecture: ArchitectureAccess,
  revision?: string,
  summary = false,
  /** Check the design folder first (Load again after a repair). */
  loadFolder = false,
) {
  if (loadFolder) await loadDesignTextForRead(architecture.root);
  if (!summary) {
    const store = await architectureAccess.open(architecture);
    if (!store) return overviewOf(null, null, null);
    const head = await readStoreIndexKeptAsync(store),
      index = revision ? await readStoreIndexKeptAsync(store, revision) : head;
    return overviewOf(store, head, index);
  }
  // One open: the view and every read after it use the same store.
  const read = await keptView(architecture, revision);
  if (!read) return overviewOf(null, null, null);
  const { store, view: shown } = read,
    active = storeActiveRevisionId(store),
    // Asked for no revision, what was read is the head, also where another
    // writer has saved since: the next read has that.
    head =
      !revision || !active || shown?.id === active
        ? shown
        : await readStoreRowsView(store);
  const index = shown && storeIndexHeader(store, shown);
  return {
    ...overviewOf(store, head && storeIndexHeader(store, head), index),
    ...(shown && index ? { summary: overviewSummary(shown) } : {}),
  };
}
/** The overview of `index` (its records as read), with `head` the active
 * revision's: its documents name the sources. */
function overviewOf(
  store: ArchitectureStore | null,
  head: FrozenIndex | null,
  index: FrozenIndex | null,
) {
  return {
    index,
    ...(store
      ? overviewRevisions(store, head?.id ?? null, index?.id ?? null)
      : {
          revisions: [],
          revisionTotal: 0,
          revisionNextOffset: null,
          branches: emptyBranches,
          displayedBranch: null,
          childCount: 0,
        }),
    activeRevision: head?.id ?? null,
    // Paths the shared design and a private source both hold.
    privateConflicts: store && head ? storeConflicts(store) : [],
    // Kept on this machine: a private source's documents (design-local.ts).
    localDocuments:
      store && index
        ? [
            ...designBoundary(
              (path) =>
                index.documents.some((d) => d.path === path)
                  ? readStoreDocument(store, index.id, path).text
                  : undefined,
              index.documents.map((d) => d.path),
            ).local,
          ]
        : [],
    sources:
      store && head
        ? sourceRegistry(
            // Its sources are the registry's alone: no other text is read.
            head.documents
              .filter((d) => d.path === sourceRegistryPath)
              .map((d) => readStoreDocument(store, head.id, d.path)),
          ).sources.map(
            ({ id, label, kind, selection, include, exclude, attach }) => ({
              id,
              label,
              kind,
              ...(selection ? { selection } : {}),
              ...(kind === "folder" && include?.length ? { include } : {}),
              ...(kind === "folder" && exclude?.length ? { exclude } : {}),
              ...(kind === "folder" && attach?.length ? { attach } : {}),
            }),
          )
        : [],
  };
}
/** A write's paths the shared design and a private source both hold
 * (design-local.ts), as its reply states them. */
export async function architecturePrivateConflicts(
  architecture: ArchitectureAccess,
) {
  const store = await architectureAccess.open(architecture);
  return store ? storeConflicts(store).map(privateConflictText) : [];
}
/** One page of stored revisions, newest first, and the named ones that exist. */
export async function architectureRevisionPage(
  architecture: ArchitectureAccess,
  offset = 0,
  limit = 50,
  query = "",
) {
  const store = await architectureAccess.open(architecture);
  if (!store) return { items: [], total: 0 };
  const page = storeRevisionPage(store, offset, limit, query);
  return { ...page, items: withBranches(store, page.items) };
}
/** Separate branches relative to the current version, a page at a time. */
export async function architectureBranches(
  architecture: ArchitectureAccess,
  state: BranchState,
  offset = 0,
  limit = 50,
) {
  const store = await architectureAccess.open(architecture);
  return store
    ? {
        counts: storeBranchCounts(store),
        ...storeBranchPage(store, state, offset, limit),
      }
    : {
        counts: { unreviewed: 0, unknown: 0, reviewed: 0 },
        items: [],
        total: 0,
      };
}
export async function branchReviewHistory(
  architecture: ArchitectureAccess,
  checkpoint: string,
  offset = 0,
  limit = 20,
) {
  const store = await architectureAccess.open(architecture);
  if (!store) throw new StudioError(404, "No architecture is available");
  if (!storeHasRevision(store, checkpoint))
    throw new StudioError(404, "Architecture revision not found");
  return storeReviewHistory(store, checkpoint, offset, limit);
}
export async function branchWithdrawalHistory(
  architecture: ArchitectureAccess,
  id: string,
  offset = 0,
  limit = 20,
) {
  const store = await architectureAccess.open(architecture);
  if (!store) throw new StudioError(404, "No architecture is available");
  return storeWithdrawalHistory(store, id, offset, limit);
}
/** The current design's planning records that link to one of `targets`:
 * the source IDs (`source:<file>#<name>`) of what a run verified. */
export async function verifiedRecords(
  architecture: ArchitectureAccess,
  targets: readonly string[],
): Promise<string[]> {
  if (!targets.length) return [];
  // The active revision's kept view (the rows', no whole index), asked for
  // the links into each target.
  const index = (await keptView(architecture))?.view;
  if (!index) return [];
  const found = new Set<string>();
  for (const target of new Set(targets))
    for (const edge of index.edgesInto(target))
      if (edge.from.startsWith("plan:")) found.add(edge.from);
  return [...found].sort();
}
export async function candidatePlanImpact(
  architecture: ArchitectureAccess,
  catalogue: SourceCatalogue,
  files: string[],
  signal: AbortSignal,
) {
  // The active revision's kept view (the rows', no whole index).
  const read = await keptView(architecture),
    store = read?.store,
    index = read?.view;
  const empty = {
    architectureRevision: index?.id ?? null,
    scopedPlanCount: 0,
    outsideScopePlanCount: 0,
    affectedPlanCount: 0,
    complete: true,
    items: [] as {
      planId: string;
      name: string;
      kind: string;
      message: string;
      target: string;
    }[],
    meaning:
      "Planning impact within the checked source scope, not a proof of requirement satisfaction.",
  };
  if (!store || !index) return empty;
  const scope = new Set(files);
  const provenance = index.documents.some((d) => d.path === sourceRegistryPath)
    ? [readStoreDocument(store, index.id, sourceRegistryPath)]
    : [];
  const records = planningRecordsFor(store, index);
  const native = authoredDocuments(index, provenance, records);
  const plans: Parameters<typeof sourcePlanningIssues>[0] = [];
  let outside = 0,
    visited = 0;
  for (const { entity, record } of sourceLinkedPlans(store, index, records)) {
    if (++visited % 64 === 0) {
      await yieldToCoordinator();
      signal.throwIfAborted();
    }
    const within = (id: string) =>
      scope.has(id.slice("source:".length, id.lastIndexOf("#")));
    const expectations = Object.fromEntries(
      Object.entries(record.sourceExpectations ?? {}).filter(([id]) =>
        within(id),
      ),
    );
    if (
      !Object.keys(expectations).length &&
      !record.links.some(
        (l) => l.target.startsWith("source:") && within(l.target),
      )
    ) {
      outside++;
      continue;
    }
    plans.push({
      entity,
      record: { ...record, sourceExpectations: expectations },
      origin: native.has(entity.document) ? "authored" : "imported",
    });
  }
  signal.throwIfAborted();
  const issues = sourcePlanningIssues(plans, catalogue, {
    inspectedFiles: scope,
    maxIssues: 10000,
  });
  const names = new Map(plans.map((p) => [p.entity.id, p.entity.name]));
  return {
    ...empty,
    scopedPlanCount: plans.length,
    outsideScopePlanCount: outside,
    affectedPlanCount: new Set(issues.map((i) => i.id)).size,
    complete: issues.length < 10000,
    items: issues.map((i) => ({
      planId: i.id,
      name: names.get(i.id) ?? i.id,
      kind: i.kind,
      message: i.message,
      target: i.target,
    })),
    meaning: outside
      ? "Planning impact within checked files only. Other plans were outside this source scope and were not assessed."
      : empty.meaning,
  };
}
/** Every work issue of `revision`, as Needs attention lists them, in a
 * list (`architectureWorkIssues`). */
export async function architectureWork(
  ...args: Parameters<typeof architectureWorkIssues>
) {
  return [...everyIssue((await architectureWorkIssues(...args)).issues)];
}
/** One page of the work issues (only `origin`'s, when given), with every
 * kind's count and shared advice (`workPage`). */
export async function architectureWorkPage(
  architecture: ArchitectureAccess,
  sources: SourceCatalogues,
  revision: string,
  page: {
    origin?: "authored" | "imported" | undefined;
    /** The first page's `key`: a later page is refused when it changed. */
    key?: string | undefined;
    offset: number;
    limit: number;
  },
  signal?: AbortSignal,
  designLoaded = false,
  report?: (progress: string) => void,
) {
  const { key, issues } = await architectureWorkIssues(
    architecture,
    sources,
    revision,
    signal,
    designLoaded,
    page.origin,
    report,
  );
  // A later page continues the first only while the issues are made from
  // the same state: else its offsets may overlap or skip.
  if (page.key !== undefined && page.key !== key)
    throw new StudioError(
      409,
      "The work to review changed since its first page was read; read it again from the start.",
    );
  return {
    revision,
    origin: page.origin ?? null,
    key,
    ...workPage(issues, page.offset, page.limit),
  };
}

/** The work issues of `revision` (only `origin`'s, when given), given one
 * at a time as they are found, and the key of what they are made from: the walk of the plan runs as they are read,
 * and none is kept, so a caller pages or counts them without holding them
 * all. Read them before the next await: the walk reads the store as it is
 * then. */
export async function architectureWorkIssues(
  architecture: ArchitectureAccess,
  sources: SourceCatalogues,
  revision: string,
  signal: AbortSignal = new AbortController().signal,
  /** The caller checked the design folder for this answer already (as
   * CodeLinkOptions' `designLoaded`): it is not checked again. */
  designLoaded = false,
  origin?: "authored" | "imported",
  report?: (progress: string) => void,
  /** Only what is wrong with this record, given what the code checks found. */
  one?: { record: string; code: readonly WorkIssue[] },
  /** Who finds what is wrong with connections and designs. */
  attention: (
    ...asked: Parameters<typeof sourceAttention>
  ) => Promise<
    Pick<Awaited<ReturnType<typeof sourceAttention>>, "issues" | "read">
  > = sourceAttention,
): Promise<{
  key: string;
  issues: Iterable<WorkItem>;
  /** The designs they were found by; none where that is to be asked again. */
  designs: DesignsRead | undefined;
}> {
  const store = await architectureAccess.open(architecture),
    index = store ? await readStoreRowsView(store, revision) : undefined;
  if (!store || !index)
    throw new StudioError(404, "Architecture revision not found");
  signal.throwIfAborted();
  report?.("Finding evidence and links to check…");
  const records = planningRecordsFor(store, index);
  const asked = one && (records.get(one.record) ?? index.entity(one.record));
  const provenance = index.documents.some((d) => d.path === sourceRegistryPath)
    ? [readStoreDocument(store, index.id, sourceRegistryPath)]
    : [];
  // Each earlier revision as a side of it: only the target records are
  // kept, and nothing of the revision whole.
  const history = await evidenceHistory(
    store,
    architecture,
    evidenceTargets(
      index,
      one
        ? { ...records, naming: () => (asked?.planning ? [asked] : []) }
        : records,
      provenance,
    ),
    signal,
    report,
  );
  report?.("Checking answers and linked code…");
  // Question answers read today's code: only for the current revision.
  const current = index.id === storeActiveRevisionId(store);
  // The plan reads below (answers, linked code, drift) read the store as one
  // check of the design folder, made here, loaded it: one for the page
  // rather than one each.
  if (current && !designLoaded) await loadDesignTextForRead(architecture.root);
  // Only the page's revision's: none when a save landed since it was read.
  const answers =
    current && (!one || asked?.kind === "question")
      ? await planQuestionAnswers({
          root: architecture.root,
          storedGraph: true,
          designLoaded: true,
          revision: index.id,
        }).catch(() => undefined)
      : undefined;
  // The issues the source and code checks find (a few, after the walk's).
  const later: WorkIssue[] = [];
  let designs: DesignsRead | undefined = {};
  const native = authoredDocuments(index, provenance, records);
  const sourcePlans = [];
  for (const { entity, record } of sourceLinkedPlans(
    store,
    index,
    records,
    one?.record,
  ))
    sourcePlans.push({
      entity,
      record,
      origin: native.has(entity.document)
        ? ("authored" as const)
        : ("imported" as const),
    });
  if (sourcePlans.length) {
    const found = await attention(sources, sourcePlans, signal);
    later.push(...found.issues);
    designs = found.read;
  }
  // Linked code and drift describe today's code: only for the current version.
  const readsCode = index.id === storeActiveRevisionId(store);
  if (readsCode)
    later.push(
      ...(one
        ? one.code
        : await keptCodeAttention(architecture.root, store, current)),
    );
  return {
    // Everything the issues are made from beyond the revision's own text:
    // two reads with one key give the same issues, so a later page of one
    // continues the other's (a save since makes the revision's code checks
    // read otherwise, or not at all).
    key: createHash("sha256")
      .update(
        JSON.stringify([
          index.id,
          current,
          readsCode,
          [...history.keys()],
          answers ? [...answers].sort(([a], [b]) => (a < b ? -1 : 1)) : null,
          later,
        ]),
      )
      .digest("hex")
      .slice(0, 32),
    designs,
    issues: (function* () {
      yield* workIssues(
        index,
        history,
        provenance,
        records,
        answers,
        origin,
        one?.record,
      );
      for (const issue of later)
        if (!origin || issue.origin === origin) yield issue;
    })(),
  };
}

/** Put the links that answer a question on the first page. The reader
 * looks up titles for the visible links only, in the same revision. */
function planningEvidence(edges: readonly FrozenEdge[], answeredBy?: string[]) {
  const answers = new Set(answeredBy);
  type Link = Pick<FrozenEdge, "from" | "kind">;
  const first: Link[] = [],
    rest: Link[] = [];
  for (const { from, kind, unresolved } of edges) {
    if (unresolved || !from.startsWith("plan:")) continue;
    if (kind !== "supports" && kind !== "satisfies") continue;
    const list = kind === "satisfies" && answers.has(from) ? first : rest;
    list.push({ from, kind });
  }
  return first.length ? first.concat(rest) : rest;
}

export async function architectureRecord(
  architecture: ArchitectureAccess,
  revision: string,
  id: string,
  /** The caller checked the design folder for this answer already (as
   * CodeLinkOptions' `designLoaded`): it is not checked again. */
  designLoaded = false,
) {
  const store = await architectureAccess.open(architecture),
    // The rows' view of the active revision while they are current: the
    // record, its document and the edges near it are read, not every record.
    index = store ? await readStoreRowsView(store, revision) : undefined;
  if (!store || !index)
    throw new StudioError(404, "Architecture revision not found");
  const entity = index.entity(id);
  if (!entity) throw noSuchRecord(index, id);
  const document = readStoreDocument(store, revision, entity.document);
  const incoming = index.edgesInto(id);
  // A question's answers, by the rule its status reads: in the current
  // revision, the satisfiers built by the plan's progress (their code
  // included); in an older one, where code is not read, the satisfiers
  // their status settles (an accepted decision).
  const byStatus = () =>
    incoming
      .filter(
        (e) =>
          e.kind === "satisfies" &&
          settledByStatus(index.entity(e.from) ?? { kind: "", status: "" }),
      )
      .map((e) => e.from);
  const answeredBy =
    entity.kind !== "question"
      ? undefined
      : index.id === storeActiveRevisionId(store)
        ? await planQuestionAnswers({
            root: architecture.root,
            storedGraph: true,
            revision: index.id,
            designLoaded,
          }).then(
            (answers) => answers?.get(id) ?? byStatus(),
            () => byStatus(),
          )
        : byStatus();
  return {
    entity,
    data: architectureDetail(document, entity.pointer),
    ...(answeredBy ? { answeredBy } : {}),
    ...recordImpact(index, id),
    /** Relationships out of the record, and the records that are its parts:
     * the overview Studio reads carries no relationships. */
    edges: index.edgesFrom(id),
    ...(entity.planning &&
    (entity.kind === "requirement" || entity.kind === "question")
      ? { incoming: planningEvidence(incoming, answeredBy) }
      : {}),
    parts: incoming.filter((e) => e.kind === "part-of").map((e) => e.from),
  };
}
/** Read recorded metadata without opening files in the source folders. */
async function recordedAttachments(
  architecture: ArchitectureAccess,
  revision: string,
) {
  const store = await architectureAccess.open(architecture);
  if (!store) throw new StudioError(404, "No architecture has been imported");
  if (!storeHasRevision(store, revision))
    throw new StudioError(404, "Architecture revision not found");
  // Only a possible inventory name collision needs the source registry.
  let registry: ReturnType<typeof sourceRegistry> | undefined;
  return revisionAttachments(
    storeDocumentPaths(store, revision)
      .filter((path) => path.startsWith(".pymtheg-imports/"))
      .map((path) => readStoreDocument(store, revision, path)),
    (id, path) => {
      registry ??= sourceRegistry(
        storeHasDocument(store, sourceRegistryPath, revision)
          ? [readStoreDocument(store, revision, sourceRegistryPath)]
          : [],
      );
      return registry.sources.some(
        (s) => s.id === id && s.documents.some((d) => d.path === path),
      );
    },
  );
}
/** A collapsed attachment list needs only the revision's recorded count. */
export async function architectureAttachmentCount(
  architecture: ArchitectureAccess,
  revision: string,
) {
  return (await recordedAttachments(architecture, revision)).length;
}
/** List the recorded attachments and check each file's current state. */
export async function architectureAttachments(
  architecture: ArchitectureAccess,
  revision: string,
) {
  const attachments = await recordedAttachments(architecture, revision);
  const listed = [];
  for (const attachment of attachments) {
    const { state, message } = await attachmentState(
      architecture.root,
      attachment,
    );
    listed.push({ ...attachment, state, ...(message ? { message } : {}) });
  }
  return listed;
}
/** One page of an attachment's text, read while it holds its recorded content. */
export async function architectureAttachmentPage(
  architecture: ArchitectureAccess,
  revision: string,
  path: string,
  source: string | undefined,
  byteOffset: number,
) {
  const listed = await recordedAttachments(architecture, revision);
  let attachment;
  try {
    // Its identity is its source plus its path (selectAttachment).
    attachment = selectAttachment(listed, path, source);
  } catch (error) {
    throw new StudioError(
      listed.some((a) => a.path === path) ? 400 : 404,
      error instanceof Error ? error.message : String(error),
    );
  }
  return readAttachmentPage(architecture.root, attachment, byteOffset);
}
export async function searchArchitecturePage(
  architecture: ArchitectureAccess,
  revision: string,
  query: string,
  offset = 0,
  limit = 100,
) {
  const store = await architectureAccess.open(architecture);
  if (!store) throw new StudioError(404, "No architecture imported");
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new StudioError(
      400,
      "Search requires a nonnegative offset and a limit from 1 to 100",
    );
  if (query.length > 256)
    throw new StudioError(400, "Search must be at most 256 characters");
  try {
    return searchStorePage(store, revision, query, offset, limit);
  } catch (error) {
    if (error instanceof UnknownArchitectureRevision)
      throw new StudioError(404, "Architecture revision not found");
    throw error;
  }
}
export async function architectureDraft(
  architecture: ArchitectureAccess,
  key?: string,
  prefer?: Parameters<typeof readStoreDraft>[2],
) {
  const store = await architectureAccess.open(architecture);
  return (
    (store ? readStoreDraft(store, key, prefer) : undefined) ?? {
      version: 0,
      draft: null,
    }
  );
}
/** The history archive, without a private source's documents unless
 * `includePrivate`, and how many private paths it left out. */
export async function exportArchitecture(
  architecture: ArchitectureAccess,
  revision: string,
) {
  const store = await architectureAccess.open(architecture);
  if (!store) throw new StudioError(404, "No architecture imported");
  if (!storeHasRevision(store, revision))
    throw new StudioError(404, "Architecture revision not found");
  return exportStoreBundle(store, revision);
}
export async function compareArchitecture(
  architecture: ArchitectureAccess,
  current: string,
  previous: string,
) {
  // Each revision as a side of it (the active one's from the rows): no
  // whole index of an earlier revision is made or kept.
  const store = await architectureAccess.open(architecture),
    a = store ? await readStoreRevisionView(store, current) : undefined,
    b = store ? await readStoreRevisionView(store, previous) : undefined;
  if (!a || !b)
    throw new StudioError(404, "Choose two retained architecture revisions");
  const difference = compareRevisions(a, b),
    // The last of an ID listed more than once, as a map of the index keeps.
    old = { get: (id: string) => b.withId(id).at(-1) },
    now = { get: (id: string) => a.withId(id).at(-1) };
  const documentCache = new Map<string, ArchitectureDocument>();
  const document = (revision: string, path: string) => {
    const key = revision + "/" + path;
    let value = documentCache.get(key);
    if (!value) {
      value = readStoreDocument(store!, revision, path);
      documentCache.set(key, value);
    }
    return value;
  };
  const recordChanges = difference.changed.map((id) => {
    const before = old.get(id)!,
      after = now.get(id)!,
      diff = fieldChanges(
        architectureDetail(document(b.id, before.document), before.pointer),
        architectureDetail(document(a.id, after.document), after.pointer),
      );
    return {
      id,
      name: after.key,
      fields: diff.changes,
      truncated: diff.truncated,
    };
  });
  const documentChanges = difference.changedDocuments.map((path) => ({
    path,
    ...changedText(
      b.documents.some((d) => d.path === path) ? document(b.id, path).text : "",
      document(a.id, path).text,
    ),
  }));
  return {
    ...difference,
    recordChanges,
    documentChanges,
    removedNames: Object.fromEntries(
      difference.removed.map((id) => [id, old.get(id)!.key]),
    ),
  };
}
