// SPDX-License-Identifier: MIT
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import { lookupEntity } from "./useEntityLookup";
import { sayLeaving } from "./useScrollMemory";
import {
  listedRevisionSchema,
  revisionPageSchema,
  impactSchema,
  type importSourceSchema,
  overviewSchema,
  differenceSchema,
  entitySchema,
  planItemSchema,
  edgeSchema,
  documentSchema,
  type ArchitectureEntity,
  type ArchitectureIndex,
  type OverviewSummary,
} from "../../src/architecture/schema";

export const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export const status = (s: string) =>
  s.replaceAll("_", " ").replaceAll("-", " ");
const incomingLink = edgeSchema.pick({ from: true, kind: true });
export interface Detail {
  /** The revision this record was read from, even while the overview refreshes. */
  revision: string;
  entity: ArchitectureEntity;
  data: unknown;
  dependents: string[];
  impact: import("zod").infer<typeof impactSchema>;
  /** Relationships out of the record. */
  edges: import("zod").infer<typeof edgeSchema>[];
  incoming: import("zod").infer<typeof incomingLink>[];
  /** Records whose parent is this one. */
  parts: string[];
  /** A question's answers: the satisfiers that make it answered. */
  answeredBy?: string[];
}
/** The stored planning record an edit replaces. */
export type PlanTarget = {
  document: string;
  originalId: string;
  itemIndex?: number | undefined;
};
export function planEdit(detail: Detail) {
  const item = planItemSchema.parse(detail.data);
  const { document, pointer } = detail.entity;
  const target: PlanTarget = {
    document,
    originalId: item.id,
    itemIndex: typeof pointer[1] === "number" ? pointer[1] : undefined,
  };
  return { item, target };
}

export async function readRecord(
  revision: string,
  id: string,
  signal: AbortSignal,
): Promise<Detail> {
  const raw = await api(
    "architecture/record?revision=" +
      revision +
      "&id=" +
      encodeURIComponent(id),
    undefined,
    signal,
  );
  if (
    !object(raw) ||
    !Object.hasOwn(raw, "data") ||
    !Array.isArray(raw.dependents) ||
    !raw.dependents.every((v) => typeof v === "string")
  )
    throw Error("Invalid architecture record response");
  return {
    revision,
    entity: entitySchema.parse(raw.entity),
    data: raw.data,
    dependents: raw.dependents,
    impact: impactSchema.parse(raw.impact),
    edges: edgeSchema.array().parse(raw.edges ?? []),
    incoming: incomingLink.array().parse(raw.incoming ?? []),
    parts: Array.isArray(raw.parts)
      ? raw.parts.filter((p): p is string => typeof p === "string")
      : [],
    ...(Array.isArray(raw.answeredBy)
      ? {
          answeredBy: raw.answeredBy.filter(
            (a): a is string => typeof a === "string",
          ),
        }
      : {}),
  };
}

export interface OpenedDocument {
  path: string;
  text: string;
  fragment?: string;
  /** The revision `text` was read at (an overview read later may be newer). */
  revision: string;
  /** The first one it was read at with this text: what is shown of it stays
   * while others write. */
  since: string;
}

export type SelectionTarget =
  | { kind: "record"; id: string; label: string; revision: string }
  | { kind: "document"; path: string; fragment: string; revision: string };

/**
 * Loads the stored architecture overview and the record, document or
 * revision comparison shown from it. Loading an overview replaces every
 * request and view of the previous one.
 */
export function useArchitectureOverview({
  refresh,
  setError,
  onRead,
}: {
  refresh: number;
  setError: Dispatch<SetStateAction<string>>;
  /** An overview was read: the design can be read (again). */
  onRead: () => void;
}) {
  const [activeRevision, setActiveRevision] = useState("");
  const [sources, setSources] = useState<
    import("zod").infer<typeof importSourceSchema>[]
  >([]);
  // A private source's documents: kept on this machine, never committed.
  const [localDocuments, setLocalDocuments] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Paths the shared design and a private source both hold.
  const [privateConflicts, setPrivateConflicts] = useState<
    { path: string; source: string }[]
  >([]);
  // Undefined until the first successful read. Null means a new project.
  const [index, setIndex] = useState<ArchitectureIndex | null>(),
    // The overview's counts: `index` comes without its records and edges,
    // which views page or look up by ID.
    [summary, setSummary] = useState<OverviewSummary | null>(null),
    [overviewPending, setOverviewPending] = useState(true),
    [revisions, setRevisions] = useState<
      import("zod").infer<typeof listedRevisionSchema>[]
    >([]),
    [revisionSummary, setRevisionSummary] = useState<
      Pick<
        import("zod").infer<typeof overviewSchema>,
        | "revisionTotal"
        | "revisionNextOffset"
        | "branches"
        | "displayedBranch"
        | "childCount"
      >
    >({
      revisionTotal: 0,
      revisionNextOffset: null,
      branches: {
        counts: { unreviewed: 0, unknown: 0, reviewed: 0 },
        unreviewed: [],
        unknown: [],
      },
      displayedBranch: null,
      childCount: 0,
    }),
    [detail, setDetail] = useState<Detail | null>(null),
    [openedDocument, setDocument] = useState<OpenedDocument | null>(null),
    [baseline, setBaseline] = useState(""),
    [difference, setDifference] = useState<
      import("zod").infer<typeof differenceSchema> | null
    >(null);
  const [impactCount, setImpactCount] = useState(30);
  const loading = useRef<AbortController | null>(null);
  /** What the last overview that could not be read said. */
  const unread = useRef("");
  const selection = useRef<AbortController | null>(null);
  /** What is being opened, and what is open: known at once, not first when it
   * is drawn. A reading that ends in between would close it again. */
  const underWay = useRef<SelectionTarget | null>(null);
  const opened = useRef<SelectionTarget | null>(null);
  /** Closes it as part of drawing; what is noted follows with the drawing. */
  function hideOpened() {
    setDetail(null);
    setDocument(null);
  }
  function closeOpened() {
    opened.current = null;
    hideOpened();
  }
  useLayoutEffect(() => {
    if (!detail && !openedDocument) opened.current = null;
  }, [detail, openedDocument]);
  const [opening, setOpening] = useState<{
    target: SelectionTarget;
    opener: Element | null;
    above: boolean;
    error?: string;
  } | null>(null);
  const comparison = useRef<AbortController | null>(null);
  // Loading an overview replaces every request and view of the previous one.
  function startLoad(keepSelection = false) {
    loading.current?.abort();
    if (!keepSelection) cancelSelection();
    comparison.current?.abort();
    const request = new AbortController();
    loading.current = request;
    return request;
  }
  function clearOverviewView() {
    closeOpened();
    setDifference(null);
    setBaseline("");
    setOverviewPending(true);
  }
  async function fetchOverview(
    request: AbortController,
    revision?: string,
    loadFolder = false,
  ) {
    try {
      return overviewSchema.parse(
        await api(
          "architecture?summary=1" +
            (revision ? "&revision=" + encodeURIComponent(revision) : "") +
            (loadFolder ? "&load=1" : ""),
          undefined,
          request.signal,
        ),
      );
    } catch (e) {
      // One that a newer read ended says nothing of the design.
      if (!request.signal.aborted) unread.current = String(e);
      throw e;
    }
  }
  function showOverview(
    request: AbortController,
    data: import("zod").infer<typeof overviewSchema>,
  ) {
    if (request.signal.aborted) return data;
    // An error shown for another reason stays.
    const before = unread.current;
    if (before) setError((shown) => (shown === before ? "" : shown));
    unread.current = "";
    onRead();
    cancelSelection();
    setIndex(data.index);
    setSummary(data.summary ?? null);
    setRevisions(data.revisions);
    setRevisionSummary({
      revisionTotal: data.revisionTotal,
      revisionNextOffset: data.revisionNextOffset,
      branches: data.branches,
      displayedBranch: data.displayedBranch,
      childCount: data.childCount,
    });
    setActiveRevision(data.activeRevision ?? data.index?.id ?? "");
    setSources(data.sources ?? []);
    setLocalDocuments(new Set(data.localDocuments ?? []));
    setPrivateConflicts(data.privateConflicts ?? []);
    return data;
  }
  function overviewSettled(request: AbortController) {
    if (!request.signal.aborted) setOverviewPending(false);
  }
  async function load(revision?: string, loadFolder = false) {
    const request = startLoad();
    clearOverviewView();
    try {
      return showOverview(
        request,
        await fetchOverview(request, revision, loadFolder),
      );
    } finally {
      overviewSettled(request);
    }
  }
  /** Reads the newest overview while the shown one stays on screen, with
   * `open`: what is to be read again from it. What it no longer has is closed
   * as it is shown, not after. Null when a later load replaced this one. It
   * replaces any load under way, so it settles that load's pending overview
   * too, as the load would have. */
  async function refreshLatest(
    /** What an earlier reading had yet to open again. */
    waiting: () => SelectionTarget | null,
  ) {
    const request = startLoad(true);
    try {
      const data = await fetchOverview(request);
      const asked = opened.current ?? waiting();
      const kept =
        !!asked &&
        !!data.index &&
        (asked.kind === "document"
          ? data.index.documents.some((d) => d.path === asked.path)
          : !!(await lookupEntity(data.index.id, asked.id, request.signal)));
      if (request.signal.aborted) return null;
      // Someone may have opened another meanwhile, be opening one (that says
      // itself when it is gone), or have closed it.
      const last = opened.current ?? waiting();
      const open = underWay.current ?? (last === asked && !kept ? null : last);
      if (!open) closeOpened();
      return { ...showOverview(request, data), open };
    } finally {
      overviewSettled(request);
    }
  }
  if (useChanged([refresh])) clearOverviewView();
  const loadLatest = useEffectEvent(() => {
    const request = startLoad();
    void fetchOverview(request)
      .then((data) => showOverview(request, data))
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.name === "AbortError"))
          setError(String(e));
      })
      .finally(() => overviewSettled(request));
  });
  useEffect(() => {
    loadLatest();
    return () => {
      loading.current?.abort();
      selection.current?.abort();
      comparison.current?.abort();
    };
  }, [refresh]);
  async function inspect(id: string, selectedIndex = index, label = id) {
    if (selectedIndex)
      await openSelection({
        kind: "record",
        id,
        label,
        revision: selectedIndex.id,
      });
  }
  async function openDocument(
    path: string,
    fragment = "",
    selectedIndex = index,
  ) {
    if (selectedIndex)
      await openSelection({
        kind: "document",
        path,
        fragment,
        revision: selectedIndex.id,
      });
  }
  // The reader stays on its current contents until the new selection is ready.
  // A retry keeps the original revision and document fragment.
  async function openSelection(
    target: SelectionTarget,
    opener = document.activeElement,
  ) {
    selection.current?.abort();
    const request = new AbortController();
    selection.current = request;
    const { signal } = request;
    underWay.current = target;
    setError("");
    // Keep the message clear of the focused result on a long page.
    const above =
      !!opener && opener.getBoundingClientRect().top > window.innerHeight / 2;
    const pending = { target, opener, above };
    setOpening(pending);
    try {
      if (target.kind === "record") {
        const record = await readRecord(target.revision, target.id, signal);
        if (signal.aborted) return;
        sayLeaving();
        opened.current = { ...target, id: record.entity.id };
        setImpactCount(30);
        setDetail(record);
        setDocument(null);
      } else {
        const { revision, path, fragment } = target;
        const doc = documentSchema.parse(
          await api(
            "architecture/document?revision=" +
              revision +
              "&path=" +
              encodeURIComponent(path),
            undefined,
            signal,
          ),
        );
        if (signal.aborted) return;
        sayLeaving();
        opened.current = target;
        setDocument((old) => ({
          ...doc,
          fragment,
          revision,
          since:
            old?.path === doc.path && old.text === doc.text
              ? old.since
              : revision,
        }));
        setDetail(null);
      }
      underWay.current = null;
      setOpening(null);
    } catch (e) {
      if (signal.aborted) return;
      underWay.current = null;
      setOpening({
        ...pending,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  function finishSelection(retry: boolean) {
    if (!opening) return;
    const { target, opener } = opening;
    if (opener instanceof HTMLElement && opener.isConnected)
      opener.focus({ preventScroll: true });
    if (retry) void openSelection(target, opener);
    else cancelSelection();
  }
  function compareWith(current: string, previous: string) {
    setBaseline(previous);
    comparison.current?.abort();
    const request = new AbortController();
    comparison.current = request;
    setDifference(null);
    if (!previous) return;
    void api(
      "architecture/compare?current=" + current + "&previous=" + previous,
      undefined,
      request.signal,
    )
      .then((v) => {
        if (!request.signal.aborted) setDifference(differenceSchema.parse(v));
      })
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.name === "AbortError"))
          setError(String(e));
      });
  }
  function cancelSelection() {
    selection.current?.abort();
    underWay.current = null;
    setOpening(null);
  }
  /** Appends the next page of older revisions to the picker. */
  async function loadOlderRevisions() {
    const offset = revisionSummary.revisionNextOffset;
    if (offset === null) return;
    const page = revisionPageSchema.parse(
      await api("architecture/revisions?offset=" + offset + "&limit=100"),
    );
    setRevisions((old) => [
      ...old,
      ...page.items.filter((r) => !old.some((o) => o.id === r.id)),
    ]);
    const next = offset + page.items.length;
    setRevisionSummary((old) => ({
      ...old,
      revisionTotal: page.total,
      revisionNextOffset: page.items.length && next < page.total ? next : null,
    }));
  }
  return {
    index: index ?? null,
    overviewLoaded: index !== undefined,
    summary,
    overviewPending,
    /** Whether the last overview asked for could not be read. */
    overviewUnread: () => unread.current !== "",
    revisions,
    revisionSummary,
    loadOlderRevisions,
    activeRevision,
    sources,
    localDocuments,
    privateConflicts,
    detail,
    openedDocument,
    closeOpened,
    hideOpened,
    /** What someone last asked to see, and has not closed. */
    wanted: () => underWay.current ?? opened.current,
    baseline,
    difference,
    impactCount,
    setImpactCount,
    load,
    refreshLatest,
    inspect,
    openDocument,
    compareWith,
    opening,
    finishSelection,
    cancelSelection,
  };
}
