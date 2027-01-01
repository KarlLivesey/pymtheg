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
import { ApiError, readUntilAnswered } from "./api";
import { nextMoment } from "./moments";
import { sayLeaving } from "./useScrollMemory";
import {
  listedRevisionSchema,
  impactSchema,
  type importSourceSchema,
  overviewSchema,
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
  /** The dependents that name it themselves, not by way of another. */
  namedBy: ReadonlySet<unknown>;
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
  /** For who does not end the read when they go on: `api`. */
  read = readUntilAnswered,
): Promise<Detail> {
  const raw = await read(
    "architecture/record?revision=" +
      revision +
      "&id=" +
      encodeURIComponent(id),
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
    namedBy: new Set(Array.isArray(raw.namedBy) ? raw.namedBy : []),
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

/** It is no longer there; the revision it was last read at may still have it. */
export interface Gone {
  path: string;
  /** The part that was asked for: the address stays as it is. */
  fragment: string;
  revision: string;
}

export type SelectionTarget =
  | { kind: "record"; id: string; label: string; revision: string }
  | { kind: "document"; path: string; fragment: string; revision: string };

type Overview = import("zod").infer<typeof overviewSchema>;

export interface OverviewUnread {
  why: string;
  /** A version was asked for by its ID. */
  isOther: boolean;
  /** None: the plan of today was asked for. */
  again: (() => unknown) | null;
}

/**
 * Loads the stored architecture overview and the record or document shown
 * from it. Loading an overview replaces every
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
  /** When the read began that found this one to be the current. */
  const [activeSince, setActiveSince] = useState(0);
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
        reviewed: [],
      },
      displayedBranch: null,
      childCount: 0,
    }),
    [detail, setDetail] = useState<Detail | null>(null),
    [openedDocument, setDocument] = useState<OpenedDocument | null>(null);
  const [impactCount, setImpactCount] = useState(30);
  const loading = useRef<AbortController | null>(null);
  /** The overview being read to take the place of the one shown: what someone
   * chooses in the old one meanwhile is opened in this one. */
  const newer = useRef<Promise<Overview> | null>(null);
  /** The version whose place a newer one took, and that one: until it is drawn
   * the old one is still on the page, and what is pressed there is meant as it
   * is now. */
  const replaced = useRef<{ was: string; by: ArchitectureIndex } | null>(null);
  /** The last overview that could not be read: why, and what asks again for
   * the same. */
  const unread = useRef<OverviewUnread | null>(null);
  const [unreadShown, setUnreadShown] = useState<OverviewUnread | null>(null);
  const selection = useRef<AbortController | null>(null);
  /** What is to be opened, and what is open: known at once, not first when it
   * is drawn. A reading that ends in between would close it again. What is to
   * be opened stands here alone: from the choice, or the adding, until it is
   * open, someone goes on (`cancelSelection`) or no reading brings it. */
  const underWay = useRef<SelectionTarget | null>(null);
  const opened = useRef<SelectionTarget | null>(null);
  /** The reading of another version that was begun only to open something of
   * it: who asks for anything else has let go of it. */
  const carrying = useRef<AbortController | null>(null);
  /** The revision each document was last read at here. */
  const readAt = useRef(new Map<string, string>());
  /** A document that was read here and that the version shown has no more. */
  const [gone, setGone] = useState<Gone | null>(null);
  /** Closes it as part of drawing; what is noted follows with the drawing. */
  function hideOpened() {
    setDetail(null);
    setDocument(null);
    setGone(null);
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
    /** It is not one record: more than one was given this ID. */
    several?: string | undefined;
  } | null>(null);
  /** The notice as it is drawn, for who asks after a reading. */
  const said = useRef(opening);
  useLayoutEffect(() => {
    said.current = opening;
  }, [opening]);
  // It is there again, in the version that is shown.
  if (
    gone &&
    index?.documents.some(({ path }) => path === gone.path) &&
    !(opening?.target.kind === "document" && opening.target.path === gone.path)
  )
    setGone(null);
  // Loading an overview replaces every request and view of the previous one.
  function startLoad(keepSelection = false) {
    loading.current?.abort();
    if (!keepSelection || carrying.current) cancelSelection();
    if (!keepSelection) replaced.current = null;
    const request = new AbortController();
    loading.current = request;
    return request;
  }
  function clearOverviewView() {
    setDetail(null);
    setDocument(null);
    setOverviewPending(true);
  }
  async function fetchOverview(
    request: AbortController,
    again: OverviewUnread["again"],
    revision?: string,
    loadFolder = false,
  ) {
    try {
      return overviewSchema.parse(
        await readUntilAnswered(
          "architecture?summary=1" +
            (revision ? "&revision=" + encodeURIComponent(revision) : "") +
            (loadFolder ? "&load=1" : ""),
          request.signal,
        ),
      );
    } catch (e) {
      // One that a newer read ended says nothing of the design.
      if (!request.signal.aborted) {
        unread.current = { why: String(e), isOther: !!revision, again };
        setUnreadShown(unread.current);
      }
      throw e;
    }
  }
  function showOverview(
    request: AbortController,
    data: Overview,
    began: number,
  ) {
    if (request.signal.aborted) return data;
    // An error shown for another reason stays.
    const before = unread.current?.why;
    if (before) setError((shown) => (shown === before ? "" : shown));
    unread.current = null;
    setUnreadShown(null);
    onRead();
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
    setActiveSince(began);
    setSources(data.sources ?? []);
    setLocalDocuments(new Set(data.localDocuments ?? []));
    setPrivateConflicts(data.privateConflicts ?? []);
    return data;
  }
  function overviewSettled(request: AbortController) {
    if (!request.signal.aborted) setOverviewPending(false);
  }
  function readOverview(...asked: Parameters<typeof fetchOverview>) {
    const [request] = asked,
      began = nextMoment();
    const reading = fetchOverview(...asked)
      .then((data) => showOverview(request, data, began))
      .finally(() => {
        if (newer.current === reading) newer.current = null;
        overviewSettled(request);
      });
    newer.current = reading;
    return reading;
  }
  /** `again` asks for the same once it could not be read, and has the design
   * folder checked: a repaired file loads. */
  function load(
    revision?: string,
    loadFolder = false,
    again: () => unknown = () => load(revision, true),
  ) {
    const request = startLoad();
    opened.current = null;
    clearOverviewView();
    return readOverview(request, again, revision, loadFolder);
  }
  /** Opens something of a plan that was not read yet. A newer reading can
   * take the place of this one at any time: it finds what is to be opened, and
   * opens it (`refreshLatest`), or lets go of it where it fails. */
  function loadAndInspect(id: string) {
    return loadAndOpen({ kind: "record", id, label: id, revision: "" });
  }
  /** Shows an earlier version of the plan with this document of it open. */
  function loadDocument({ path, fragment, revision }: Gone) {
    return loadAndOpen({ kind: "document", path, fragment, revision });
  }
  async function loadAndOpen(
    target: SelectionTarget,
    loadFolder = false,
  ): Promise<void> {
    const reading = load(target.revision || undefined, loadFolder, () =>
      loadAndOpen(target, true),
    );
    underWay.current = target;
    if (target.revision) {
      carrying.current = loading.current;
      setOpening({ target, opener: document.activeElement, above: false });
    }
    try {
      const { index } = await reading;
      carrying.current = null;
      // Someone has gone on, or another reading has opened it.
      if (underWay.current === target && index)
        await openSelection({ ...target, revision: index.id }, index);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (underWay.current === target) cancelSelection();
      throw error;
    }
  }
  /** Reads the newest overview while the shown one stays on screen, with what
   * was being opened until then; null when a later load replaced this one. It
   * replaces any load under way, so it settles that load's pending overview
   * too, as the load would have. */
  async function refreshLatest(again: () => unknown, loadFolder = false) {
    const request = startLoad(true);
    try {
      const began = nextMoment(),
        data = await fetchOverview(request, again, undefined, loadFolder);
      if (request.signal.aborted) return null;
      if (index && data.index && data.index.id !== index.id)
        replaced.current = { was: index.id, by: data.index };
      const target = underWay.current;
      // It is to be opened from here on, by whoever asked for this. That one
      // could not be opened stays said.
      if (target) {
        selection.current?.abort();
        setOpening(null);
      }
      return { ...showOverview(request, data, began), target };
    } catch (error) {
      // What nothing else reads any more is not opened by a later reading.
      if (
        !request.signal.aborted &&
        (selection.current?.signal.aborted ?? true)
      )
        underWay.current = null;
      throw error;
    } finally {
      overviewSettled(request);
    }
  }
  if (useChanged([refresh])) clearOverviewView();
  const loadLatest = useEffectEvent(() => {
    readOverview(startLoad(), null).catch((e: unknown) => {
      if (!(e instanceof Error && e.name === "AbortError")) setError(String(e));
    });
  });
  useEffect(() => {
    loadLatest();
    return () => {
      loading.current?.abort();
      selection.current?.abort();
    };
  }, [refresh]);
  async function inspect(
    id: string,
    selectedIndex = index,
    label = id,
    /** What is open is only read again: nobody has gone on. */
    isAgain = false,
  ) {
    if (selectedIndex)
      await openSelection(
        { kind: "record", id, label, revision: selectedIndex.id },
        selectedIndex,
        document.activeElement,
        isAgain,
      );
  }
  async function openDocument(
    path: string,
    fragment = "",
    selectedIndex = index,
  ) {
    if (selectedIndex)
      await openSelection(
        { kind: "document", path, fragment, revision: selectedIndex.id },
        selectedIndex,
      );
  }
  /** The list can have a record already that the design shown has not. */
  async function readListed(
    { revision, id }: SelectionTarget & { kind: "record" },
    request: AbortController,
  ) {
    const { signal } = request;
    try {
      return await readRecord(revision, id, signal);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      if (revision !== activeRevision) throw error;
      const newest = (await fetchOverview(request, null)).index?.id;
      if (!newest || newest === revision) throw error;
      return readRecord(newest, id, signal);
    }
  }
  // The reader stays on its current contents until the new selection is ready.
  // A retry keeps the original revision and document fragment.
  async function openSelection(
    target: SelectionTarget,
    /** The version it is chosen in. */
    at: ArchitectureIndex | null,
    opener = document.activeElement,
    isAgain = false,
  ) {
    dropVersion();
    selection.current?.abort();
    const request = new AbortController();
    selection.current = request;
    const { signal } = request;
    if (replaced.current && at?.id === replaced.current.was) {
      at = replaced.current.by;
      target = { ...target, revision: at.id };
    }
    underWay.current = target;
    setError("");
    // The message stands at the foot of the page, but not over what has the
    // focus there.
    const above =
      !!opener &&
      !opener.matches("body, main") &&
      opener.getBoundingClientRect().bottom > window.innerHeight - 200;
    let pending = { target, opener, above };
    // That another could not be opened stays said.
    const says = (next: typeof opening) =>
      setOpening((now) => (isAgain && now?.error ? now : next));
    says(pending);
    // One that cannot be read says so itself.
    const read = await newer.current?.catch(() => null);
    if (signal.aborted) return;
    if (read?.index) {
      at = read.index;
      target = { ...target, revision: read.index.id };
      underWay.current = target;
      pending = { ...pending, target };
    }
    try {
      if (target.kind === "record") {
        const record = await readListed(target, request);
        if (signal.aborted) return;
        sayLeaving();
        opened.current = { ...target, id: record.entity.id };
        setImpactCount(30);
        setDetail(record);
        setDocument(null);
        setGone(null);
      } else {
        const { revision, path, fragment } = target;
        if (
          readAt.current.has(path) &&
          at?.id === revision &&
          !at.documents.some((one) => one.path === path)
        )
          return closeGone(path, fragment);
        const doc = documentSchema.parse(
          await readUntilAnswered(
            "architecture/document?revision=" +
              revision +
              "&path=" +
              encodeURIComponent(path),
            signal,
          ),
        );
        if (signal.aborted) return;
        sayLeaving();
        opened.current = target;
        readAt.current.set(path, revision);
        setGone(null);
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
      says(null);
    } catch (e) {
      if (signal.aborted) return;
      underWay.current = null;
      if (
        target.kind === "document" &&
        e instanceof ApiError &&
        e.status === 404 &&
        readAt.current.has(target.path)
      )
        return closeGone(target.path, target.fragment);
      setOpening({
        ...pending,
        error: e instanceof Error ? e.message : String(e),
        several: e instanceof ApiError ? e.several : undefined,
      });
    }
  }
  function finishSelection(retry: boolean) {
    if (!opening) return;
    const { target, opener } = opening;
    if (opener instanceof HTMLElement && opener.isConnected)
      opener.focus({ preventScroll: true });
    if (retry) void openSelection(target, index ?? null, opener);
    else cancelSelection();
  }
  /** Says in its place that it is no longer there. */
  function closeGone(path: string, fragment: string) {
    cancelSelection();
    closeOpened();
    setGone({ path, fragment, revision: readAt.current.get(path)! });
  }
  /** The version that is shown stays: what is chosen in it opens in it. */
  function dropVersion() {
    if (!carrying.current) return;
    carrying.current.abort();
    carrying.current = null;
    newer.current = null;
    setOverviewPending(false);
  }
  function cancelSelection() {
    dropVersion();
    selection.current?.abort();
    underWay.current = null;
    setOpening(null);
  }
  return {
    index: index ?? null,
    overviewLoaded: index !== undefined,
    summary,
    overviewPending,
    /** Whether the last overview asked for could not be read. */
    overviewUnread: () => unread.current !== null,
    unread: unreadShown,
    revisions,
    revisionSummary,
    activeRevision,
    activeSince,
    sources,
    localDocuments,
    privateConflicts,
    detail,
    openedDocument,
    gone,
    closeOpened,
    hideOpened,
    /** What someone last asked to see, and has not closed. */
    wanted: () => underWay.current ?? opened.current,
    /** What was asked for by an ID that several have, as long as that is said. */
    unclear: () => {
      const { target, several } = said.current ?? {};
      return several && target?.kind === "record" ? target : null;
    },
    impactCount,
    setImpactCount,
    load,
    loadAndInspect,
    loadDocument,
    refreshLatest,
    inspect,
    openDocument,
    opening,
    finishSelection,
    cancelSelection,
  };
}
