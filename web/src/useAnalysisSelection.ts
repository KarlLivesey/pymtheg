// SPDX-License-Identifier: MIT
// What the analysis pane shows: the selected view and, per view, its finding
// filter and search, compared run, trace property and step, and whether an
// exported report includes source text. Kept while the views switch. On
// narrow screens a chosen view is scrolled into sight and focused.
import {
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useChanged } from "./useChanged";
import type { AnalysisResult } from "../../src/reporting/report";
import { eventTerm, type EventFilter } from "./EventSearch";

export type AnalysisSelection = ReturnType<typeof useAnalysisSelection>;

export function isAnalysisStacked() {
  return window.matchMedia("(max-width: 920px)").matches;
}

// Keep the current trace's controls when a different analysis tab is open.
export function useTraceSettings(runId: string | undefined, property: string) {
  const [eventQuery, setEventQuery] = useState("");
  const [exactEvent, setExactEvent] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [pinnedStep, setPinnedStep] = useState<number | null>(null);
  const [follow, setFollow] = useState<string | null>(null);
  const [matchingEventsOnly, setMatchingEventsOnly] = useState(false);
  if (
    matchingEventsOnly &&
    (follow === null || !eventTerm({ query: eventQuery, exact: exactEvent }))
  )
    setMatchingEventsOnly(false);
  if (useChanged([runId, property])) {
    setEventQuery("");
    setExactEvent(false);
    setQuery("");
    setOnlyChanges(false);
    setPinnedStep(null);
    setFollow(null);
  }
  return {
    eventQuery,
    setEventQuery,
    exactEvent,
    setExactEvent,
    searchForEvent: (name: string) => {
      setEventQuery(name);
      setExactEvent(true);
    },
    query,
    setQuery,
    onlyChanges,
    setOnlyChanges,
    pinnedStep,
    setPinnedStep,
    follow,
    setFollow,
    matchingEventsOnly,
    setMatchingEventsOnly,
  };
}

export type TraceSettings = ReturnType<typeof useTraceSettings>;

// Work and Evidence each keep their own search and page for the current run.
export function useResultListSettings(
  runId: string | undefined,
  initialFilter = "all",
) {
  const defaults = {
    runId,
    query: "",
    filter: "all",
    method: "all",
    start: 0,
    includeScope: false,
  };
  const [settings, setSettings] = useState(() => ({
    ...defaults,
    filter: initialFilter,
  }));
  if (settings.runId !== runId) setSettings(defaults);
  return {
    ...settings,
    setQuery: (query: string) => setSettings({ ...settings, query, start: 0 }),
    setIncludeScope: (includeScope: boolean) =>
      setSettings({ ...settings, includeScope, start: 0 }),
    setMethod: (method: string) =>
      setSettings({ ...settings, method, start: 0 }),
    setFilter: (filter: string) =>
      setSettings({ ...settings, filter, start: 0 }),
    setStart: (start: number) => setSettings({ ...settings, start }),
    reset: (filter = "all") => setSettings({ ...defaults, filter }),
  };
}

export type EventListSettings = {
  open: boolean;
  filter: EventFilter;
  onlyMissing: boolean;
  start: number;
};

export const closedPath = {
  open: false,
  start: 0,
  eventQuery: "",
  exactEvent: false,
  match: null as number | null,
};

export type EventControls = {
  list: EventListSettings;
  path: typeof closedPath;
};

// Imported results can have separate lists and paths. Keep their controls
// only for the current run and result set.
export function useEvidenceSettings(
  runId: string | undefined,
  results: AnalysisResult[] | undefined,
  initialFilter: string,
) {
  const settings = useResultListSettings(runId, initialFilter);
  const [events, setEvents] = useState(
    () => new WeakMap<AnalysisResult, EventControls>(),
  );
  if (useChanged([runId, results])) setEvents(new WeakMap());
  return { ...settings, events };
}

// Each run has at most one required path. Changing the baseline should
// leave the current path open at the same step.
function usePathSettings(active: boolean, owner: string | undefined) {
  const defaults = { ...closedPath, owner };
  const [path, setPath] = useState(defaults);
  if (active && owner !== path.owner) setPath(defaults);
  return pathControls(path, setPath);
}

export function pathControls<T extends typeof closedPath>(
  path: T,
  setPath: Dispatch<SetStateAction<T>>,
) {
  return {
    open: path.open,
    eventQuery: path.eventQuery,
    exactEvent: path.exactEvent,
    match: path.match,
    setEventQuery: (eventQuery: string) =>
      setPath({ ...path, eventQuery, match: null }),
    setExactEvent: (exactEvent: boolean) =>
      setPath({ ...path, exactEvent, match: null }),
    searchForEvent: (name: string) =>
      setPath({ ...path, eventQuery: name, exactEvent: true }),
    showMatch: (index: number) =>
      setPath({ ...path, start: index, match: index }),
    showStep: (index: number) =>
      setPath({ ...path, open: true, start: index, match: null }),
    setOpen: (open: boolean) =>
      setPath((p) => (p.open === open ? p : { ...p, open })),
    paging: {
      row: path.start,
      onMove: (start: number) => setPath((p) => ({ ...p, start, match: null })),
    },
  };
}

export type PathSettings = ReturnType<typeof usePathSettings>;

export type FileFindingScope = "all" | "traced" | "added" | "notReported";

// Inspecting a previous snapshot temporarily selects that run. Reset the
// controls only when Compare itself displays a different pair.
export function useComparisonSettings(
  active: boolean,
  current: string | undefined,
  baseline: string,
) {
  const findingDefaults = {
    findingQuery: "",
    findingGroup: "",
    findingSeverity: "all",
    findingFile: null as string | null,
    tracedOnly: false,
  };
  const defaults = {
    current,
    baseline,
    showUnchanged: false,
    showFiles: false,
    showScope: false,
    fileFilter: { query: "", change: "", findings: "" },
    workQuery: "",
    eventFilter: { query: "", exact: false },
    eventDifferences: false,
    ...findingDefaults,
    starts: {
      files: 0,
      scope: 0,
      progress: 0,
      events: 0,
      paired: 0,
      unpaired: 0,
      current: 0,
      previous: 0,
    },
  };
  const [settings, setSettings] = useState(defaults);
  if (
    active &&
    (current !== settings.current || baseline !== settings.baseline)
  )
    setSettings(defaults);
  const { starts } = settings;
  const currentPath = usePathSettings(active, current);
  const previousPath = usePathSettings(active, baseline);
  function updateFindings(filters: Partial<typeof findingDefaults>) {
    setSettings({
      ...settings,
      ...filters,
      starts: { ...starts, current: 0, previous: 0 },
    });
  }
  return {
    ...settings,
    currentPath,
    previousPath,
    paging: (list: keyof typeof starts) => ({
      initialRow: starts[list],
      onMove: (start: number) =>
        setSettings({ ...settings, starts: { ...starts, [list]: start } }),
    }),
    setShowUnchanged: (showUnchanged: boolean) =>
      setSettings({
        ...settings,
        showUnchanged,
        starts: { ...starts, paired: 0 },
      }),
    setShowFiles: (showFiles: boolean) =>
      setSettings({ ...settings, showFiles }),
    setShowScope: (showScope: boolean) =>
      setSettings({ ...settings, showScope }),
    setFileFilter: (fileFilter = defaults.fileFilter) =>
      setSettings({ ...settings, fileFilter, starts: { ...starts, files: 0 } }),
    setEventDifferences: (eventDifferences: boolean) =>
      setSettings({
        ...settings,
        eventDifferences,
        starts: { ...starts, events: 0 },
      }),
    setEventFilter: (eventFilter: EventFilter) =>
      setSettings({
        ...settings,
        eventFilter,
        starts: { ...starts, events: 0 },
      }),
    setWorkQuery: (workQuery: string) =>
      setSettings({
        ...settings,
        workQuery,
        starts: { ...starts, paired: 0, unpaired: 0 },
      }),
    resetFindingFilters: () => updateFindings(findingDefaults),
    setFindingFile: (findingFile: string | null, scope?: FileFindingScope) => {
      if (scope !== undefined)
        return updateFindings({
          ...findingDefaults,
          findingFile,
          findingGroup:
            scope === "added" || scope === "notReported" ? scope : "",
          tracedOnly: scope === "traced",
        });
      updateFindings({
        findingFile,
        findingQuery: findingFile === null ? settings.findingQuery : "",
      });
    },
    setTracedOnly: (tracedOnly: boolean) => updateFindings({ tracedOnly }),
    setFindingGroup: (findingGroup: string) => updateFindings({ findingGroup }),
    setFindingSeverity: (findingSeverity: string) =>
      updateFindings({ findingSeverity }),
    setFindingQuery: (findingQuery: string) => updateFindings({ findingQuery }),
  };
}

export function useAnalysisSelection(
  runId: string | undefined,
  editorOpen: boolean,
) {
  const contentRef = useRef<HTMLDivElement>(null);
  const revealAnalysis = useRef(false);
  const returnSource = useRef<string | undefined>(undefined);
  function focusAnalysis() {
    contentRef.current?.focus({ preventScroll: true });
    contentRef.current?.scrollIntoView({ block: "start" });
  }
  const [tab, setTab] = useState("findings"),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all"),
    [findingFile, setFindingFile] = useState<string | null>(null),
    [tracedOnly, setTracedOnly] = useState(false),
    [trace, setTrace] = useState({ runId, propertyId: "" }),
    [traceIndex, setTraceIndex] = useState(0),
    [baseline, setBaseline] = useState(""),
    [originalPaths, setOriginalPaths] = useState(false),
    [includeSource, setIncludeSource] = useState(false);
  // The same property can pass in the new run while another one fails.
  if (useChanged([runId])) {
    setFindingFile(null);
    setTracedOnly(false);
    // Permission to include source or local paths applies only to the selected run.
    setOriginalPaths(false);
    setIncludeSource(false);
    // Compare can select a trace and its owning run in the same action.
    if (trace.runId !== runId) setTrace({ runId, propertyId: "" });
    setTraceIndex(0);
  }
  useLayoutEffect(() => {
    if (!editorOpen || !revealAnalysis.current) return;
    revealAnalysis.current = false;
    const source = returnSource.current;
    returnSource.current = undefined;
    if (tab === "compare" && source) {
      const buttons = contentRef.current?.querySelectorAll<HTMLButtonElement>(
        "[data-comparison-source]",
      );
      const matches = Array.from(buttons ?? []).filter(
        (button) => button.dataset.comparisonSource === source,
      );
      if (matches.length === 1) {
        matches[0]!.focus({ preventScroll: true });
        matches[0]!.scrollIntoView({ block: "center" });
        return;
      }
    }
    focusAnalysis();
  }, [tab, editorOpen]);
  function selectTab(id: string, focusContent = false) {
    if (focusContent || isAnalysisStacked()) {
      if (tab === id && editorOpen) focusAnalysis();
      else revealAnalysis.current = true;
    }
    setTab(id);
  }
  function resetFindingFilters() {
    setQuery("");
    setFilter("all");
    setFindingFile(null);
    setTracedOnly(false);
  }
  // Evidence owns its filters while the editor is open. Only seed them
  // for the visit that starts from the pending count on Overview.
  const [pendingRun, setPendingRun] = useState<string>();
  if (pendingRun && (!editorOpen || pendingRun !== runId))
    setPendingRun(undefined);
  function openOverviewResults(view: "findings" | "evidence") {
    if (view === "findings") resetFindingFilters();
    else setPendingRun(runId);
    selectTab(view, true);
  }
  function openTrace(propertyId: string, owner = runId) {
    setTrace({ runId: owner, propertyId });
    setTraceIndex(0);
    selectTab("trace", true);
  }
  function compareWith(runId: string, source?: string) {
    returnSource.current = source;
    setBaseline(runId);
    // The History action disappears on navigation, so move focus on desktop too.
    revealAnalysis.current = true;
    setTab("compare");
  }
  return {
    contentRef,
    tab,
    setTab,
    selectTab,
    resetFindingFilters,
    openOverviewResults,
    initialEvidenceFilter: pendingRun ? "unresolved" : "all",
    openTrace,
    compareWith,
    query,
    setQuery,
    filter,
    setFilter,
    findingFile,
    setFindingFile,
    tracedOnly,
    setTracedOnly,
    selectedResult: trace.propertyId,
    setSelectedResult: (propertyId: string) => setTrace({ runId, propertyId }),
    traceIndex,
    setTraceIndex,
    baseline,
    setBaseline,
    originalPaths,
    setOriginalPaths,
    includeSource,
    setIncludeSource,
  };
}
