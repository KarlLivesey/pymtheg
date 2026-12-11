// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import {
  listedRevisionSchema,
  revisionPageSchema,
  impactSchema,
  type importSourceSchema,
  overviewSchema,
  differenceSchema,
  entitySchema,
  edgeSchema,
  documentSchema,
  type ArchitectureEntity,
  type ArchitectureIndex,
  type OverviewSummary,
  planItemSchema,
  type PlanItem,
} from "../../src/architecture/schema";

export const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export const status = (s: string) =>
  s.replaceAll("_", " ").replaceAll("-", " ");
export interface Detail {
  entity: ArchitectureEntity;
  /** The revision the record was read at. */
  revision: string;
  data: unknown;
  dependents: string[];
  impact: import("zod").infer<typeof impactSchema>;
  /** Relationships out of the record. */
  edges: import("zod").infer<typeof edgeSchema>[];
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
/** A shown planning record as the record form edits it: its contents and
 * the stored record a save replaces. */
export function editablePlan(
  detail: Detail,
): { item: PlanItem; target: PlanTarget } | undefined {
  if (!detail.entity.id.startsWith("plan:")) return undefined;
  const item = planItemSchema.safeParse(detail.data);
  if (!item.success) return undefined;
  const at = detail.entity.pointer[1];
  return {
    item: item.data,
    target: {
      document: detail.entity.document,
      originalId: item.data.id,
      itemIndex: typeof at === "number" ? at : undefined,
    },
  };
}
export interface OpenedDocument {
  path: string;
  text: string;
  fragment?: string;
  /** The revision `text` was read at (an overview read later may be newer). */
  revision: string;
}

/**
 * Loads the stored architecture overview and the record, document or
 * revision comparison shown from it. Loading an overview replaces every
 * request and view of the previous one.
 */
export function useArchitectureOverview({
  refresh,
  setError,
}: {
  refresh: number;
  setError: (message: string) => void;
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
  const [index, setIndex] = useState<ArchitectureIndex | null>(null),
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
  const selection = useRef<AbortController | null>(null);
  const comparison = useRef<AbortController | null>(null);
  // Loading an overview replaces every request and view of the previous one.
  function startLoad() {
    loading.current?.abort();
    selection.current?.abort();
    comparison.current?.abort();
    const request = new AbortController();
    loading.current = request;
    return request;
  }
  function clearOverviewView() {
    setDetail(null);
    setDocument(null);
    setDifference(null);
    setBaseline("");
    setOverviewPending(true);
  }
  async function fetchOverview(
    request: AbortController,
    revision?: string,
    loadFolder = false,
  ) {
    return overviewSchema.parse(
      await api(
        "architecture?summary=1" +
          (revision ? "&revision=" + encodeURIComponent(revision) : "") +
          (loadFolder ? "&load=1" : ""),
        undefined,
        request.signal,
      ),
    );
  }
  function showOverview(
    request: AbortController,
    data: import("zod").infer<typeof overviewSchema>,
  ) {
    if (request.signal.aborted) return data;
    selection.current?.abort();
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
  /** Reads the newest overview while the shown one stays on screen; null
   * when a later load replaced this one. It replaces any load under way, so
   * it settles that load's pending overview too, as the load would have. */
  async function refreshLatest() {
    const request = startLoad();
    try {
      const data = await fetchOverview(request);
      return request.signal.aborted ? null : showOverview(request, data);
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
  async function inspect(id: string, selectedIndex = index) {
    if (!selectedIndex) return;
    selection.current?.abort();
    const request = new AbortController();
    selection.current = request;
    try {
      setError("");
      const raw = await api(
        "architecture/record?revision=" +
          selectedIndex.id +
          "&id=" +
          encodeURIComponent(id),
        undefined,
        request.signal,
      );
      if (
        !object(raw) ||
        !Object.hasOwn(raw, "data") ||
        !Array.isArray(raw.dependents) ||
        !raw.dependents.every((v) => typeof v === "string")
      )
        throw Error("Invalid architecture record response");
      if (request.signal.aborted) return;
      setImpactCount(30);
      setDetail({
        entity: entitySchema.parse(raw.entity),
        revision: selectedIndex.id,
        data: raw.data,
        dependents: raw.dependents,
        impact: impactSchema.parse(raw.impact),
        edges: edgeSchema.array().parse(raw.edges ?? []),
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
      });
      setDocument(null);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setError(String(e));
    }
  }
  async function openDocument(
    name: string,
    fragment = "",
    selectedIndex = index,
  ) {
    if (!selectedIndex) return;
    selection.current?.abort();
    const request = new AbortController();
    selection.current = request;
    try {
      const doc = documentSchema.parse(
        await api(
          "architecture/document?revision=" +
            selectedIndex.id +
            "&path=" +
            encodeURIComponent(name),
          undefined,
          request.signal,
        ),
      );
      if (request.signal.aborted) return;
      setDocument({ ...doc, fragment, revision: selectedIndex.id });
      setDetail(null);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setError(String(e));
    }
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
    index,
    summary,
    overviewPending,
    revisions,
    revisionSummary,
    loadOlderRevisions,
    activeRevision,
    sources,
    localDocuments,
    privateConflicts,
    detail,
    setDetail,
    openedDocument,
    setDocument,
    baseline,
    difference,
    impactCount,
    setImpactCount,
    load,
    refreshLatest,
    inspect,
    openDocument,
    compareWith,
    cancelSelection,
  };
}
