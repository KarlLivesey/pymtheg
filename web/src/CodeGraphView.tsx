// SPDX-License-Identifier: MIT
// The code graph screen: the project's indexed code one level at a time.
// Folders and files first; open a folder to go down, open a file to see its
// declarations. Links between nodes are counted per pair, never drawn one
// by one, so a large project stays responsive.
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { useGraphPlace, type GraphStart } from "./code-graph-history";
import { GraphBreadcrumbs } from "./GraphBreadcrumbs";
import { GraphLevelLoading, GraphPages } from "./GraphPages";
import { draw, panelFor, type Level } from "./code-graph-draw";
import { apiJson } from "./api";
import { useGraphLevel } from "./useGraphLevel";
import { CodeGraphCanvas, short } from "./CodeGraphCanvas";
import { CallPathResult, CallPathStart } from "./CodeGraphPath";
import { CodeGraphPanel, type FocusTarget } from "./CodeGraphPanel";
import { GraphReadError } from "./GraphReadError";
import { Empty } from "./ui/Empty";
import { ReindexCode } from "./ReindexCode";
import { OneAction } from "./OneAction";
import { planOverlay, planRequest, type PlanStatus } from "./code-graph-plan";
import { Slot } from "./Slots";
import { CodeUses } from "./CodeUses";
import { allShown, DrawingMenu } from "./code/DrawingMenu";
import { FilePage } from "./code/FilePage";
import { FolderPage } from "./code/FolderPage";
import { PlanHere } from "./code/PlanHere";
import { PlanDrift } from "./CodeGraphPlan";
import type { IsYours } from "./plan/slates";
import { drawnPart } from "./code/drawn-part";
import { Button } from "./ui/Button";
import { Segmented } from "./ui/Segmented";
import type { Address } from "./address";
import type { Ask } from "./useAddress";
import { isFocusFree } from "./free-focus";
import { usePhone } from "./useCompactArchitecture";
import { usePanelRead } from "./usePanelRead";
import { StudioAway, WhileUnread } from "./StudioAway";

export function CodeGraphView({
  start,
  ask,
  onShown,
  codeChanges,
  onIndexed,
  planningChanges = 0,
  saidRound,
  isYours,
  onOpenRecord,
  onVersions,
}: {
  start: GraphStart;
  /** The address the browser asked for last, of any place. */
  ask: Ask;
  onShown: (address: Address) => void;
  codeChanges: number;
  onIndexed: (completedRevision?: number) => void;
  /** Counts planning store changes by any process, so the plan is read again. */
  planningChanges?: number;
  /** Another number whenever something may have been said of the code. */
  saidRound: string;
  isYours: IsYours;
  /** Opens a planning record (`R1`) in the architecture view. */
  onOpenRecord?: ((item: string) => void) | undefined;
  /** Goes to the versions of the plan. */
  onVersions: () => void;
}) {
  const {
    level,
    setLevel,
    selected,
    setSelected,
    goingInto,
    listed: amount,
    setListed,
    isDrawn: isDrawingAsked = false,
    setDrawn,
  } = useGraphPlace(start, ask, onShown);
  const {
    status,
    initialStatusPending,
    firstProblem,
    statusError,
    retryStatus,
    data,
    dataForPlan,
    levelError,
    retryLevel,
    searchCancelled,
    cancelSearch,
    refreshingLinks,
  } = useGraphLevel(
    level,
    codeChanges,
    // A file that is read as its text is no level that is drawn.
    level.type !== "file" || isDrawingAsked,
  );
  const [shown, setShown] = useState(allShown);
  const { kinds, showOpen, showPlan, planOnly } = shown;
  // The plan as the server works it out for this level's nodes; the last
  // answer is kept for the legend while the next level's is read.
  const [planRead, setPlanRead] = useState<{
    key: string;
    /** The level and version it answers: kept on screen while re-read. */
    shape: string;
    plan: PlanStatus;
  } | null>(null);
  const plan = planRead?.plan ?? null;
  // Read the plan again after planning from the graph (or any change to
  // the planning store, by Studio, the CLI or an agent).
  const [planTick, setPlanTick] = useState(0);
  // The version shown: the open one (or the latest) unless one is chosen.
  const [planVersion, setPlanVersion] = useState("");
  const openVersion = plan?.versions.find((v) => v.status === "open");
  const viewedVersion = planVersion || plan?.version?.id;
  // The declaration a call path starts from, chosen in the panel.
  const [pathStart, setPathStart] = useState<FocusTarget | null>(null);
  // Folder nodes and links arrive separately. Read the plan once for the
  // same nodes and version, even when a refresh replaces their objects.
  // Folders that are the only thing in the one above them are gone through:
  // what stands on the screen is of the first with a choice.
  const dir =
    data && level.type === "folder" && "dir" in data ? data.dir : undefined;
  const shownLevel =
    level.type === "folder" && dir !== undefined && dir !== level.dir
      ? { ...level, dir }
      : level;
  const [passed, setPassed] = useState<ReadonlySet<string>>(new Set<string>());
  if (level.type === "folder" && dir !== undefined && dir !== level.dir) {
    const between = foldersBetween(level.dir, dir);
    if (between.some((folder) => !passed.has(folder)))
      setPassed(new Set([...passed, ...between]));
  }
  const planShape = useMemo(() => {
    const ask = planRequest(level, dataForPlan);
    return (
      ask && JSON.stringify({ level: ask, version: planVersion || undefined })
    );
  }, [level, dataForPlan, planVersion]);
  // Of a file that is not in the index there is nothing to draw.
  const isDrawn =
    isDrawingAsked && !(data && "symbols" in data && !data.exists);
  // A file is read as its text and a folder as a list; the drawing of either is
  // there for who asks for it. Both read what they show by themselves.
  const folder =
    level.type === "folder" && data && "linksReady" in data && !isDrawn
      ? data
      : null;
  const isFolder = level.type === "folder" && !isDrawn,
    isFile = level.type === "file" && !isDrawn;
  const isList = isFile || isFolder;
  // The rows of a list are what one waits for: the plan beside them is asked
  // for after them, as it can hold them up.
  const round = `${codeChanges} ${planningChanges} ${planTick}`,
    rowsAsked = isFolder ? JSON.stringify([level.dir, round]) : "",
    [rowsRead, setRowsRead] = useState("");
  if (!isFolder && rowsRead) setRowsRead("");
  const isPlanAwaited = rowsRead !== rowsAsked;
  const planKey = JSON.stringify([planShape, round]);
  const [planFailed, setPlanFailed] = useState<{
    key: string;
    error: string;
  } | null>(null);
  const planError = planFailed?.key === planKey ? planFailed.error : "";
  useEffect(() => {
    // The plan over the nodes on screen (none when the project has no plan).
    if (!planShape || isPlanAwaited) return;
    const abort = new AbortController();
    apiJson("code-graph/plan-level", { body: planShape }, abort.signal)
      .then((p) => {
        if (abort.signal.aborted) return;
        setPlanFailed(null);
        setPlanRead({ key: planKey, shape: planShape, plan: p as PlanStatus });
      })
      .catch((e) => {
        // The graph stands without its plan; the error says why.
        if (!abort.signal.aborted)
          setPlanFailed({ key: planKey, error: String(e) });
      });
    return () => abort.abort();
  }, [planKey, planShape, isPlanAwaited]);

  const isPlanShown = showPlan || isList;
  const overlay = useMemo(
    () =>
      (data || isFile) &&
      isPlanShown &&
      planRead?.shape === planShape &&
      plan?.version
        ? planOverlay(plan, data)
        : null,
    [data, isFile, isPlanShown, planRead, planShape, plan],
  );
  const drawn = useMemo(
    () => (data ? draw(data, kinds, overlay) : null),
    [data, kinds, overlay],
  );
  const graph = useRef<HTMLElement>(null);
  // Into a folder or a file and back: the row that was pressed is gone.
  const page =
      level.type === "folder"
        ? level.dir
        : level.type === "file"
          ? level.path
          : null,
    pageBefore = useRef(page);
  useLayoutEffect(() => {
    if (pageBefore.current === page) return;
    pageBefore.current = page;
    if (page !== null && graph.current && isFocusFree(graph.current))
      graph.current.focus({ preventScroll: true });
  }, [page]);
  /** The button that was pressed goes: the focus stays with the code. */
  const drawIt = (isDrawn: boolean) => {
    setDrawn(isDrawn);
    graph.current?.focus({ preventScroll: true });
  };
  /** A drawing has a part of a large folder or file: the one that has `chosen`,
   * where that may be another than is there. */
  const drawWith = (
    level: Extract<Level, { type: "folder" | "file" }>,
    chosen: string | undefined,
  ) => {
    if (chosen !== undefined) setLevel({ ...level, anchor: chosen }, chosen);
    drawIt(true);
  };
  const onPhone = usePhone();
  // A field has no box of its own: the declaration that holds it has.
  const isHeld =
    isDrawn &&
    level.type === "file" &&
    !!drawn &&
    !!selected &&
    !selected.startsWith("@") &&
    !drawn.nodes.some(({ id }) => id === selected);
  const holder = usePanelRead<{ id: string | null }>(
    isHeld ? "code-graph/drawn-in?id=" + encodeURIComponent(selected) : "",
    codeChanges,
  );
  const boxOfChosen = isHeld ? (holder.last?.id ?? null) : selected;
  const drawing =
    drawn && (level.type === "file" || level.type === "folder")
      ? drawnPart(drawn, boxOfChosen, onPhone)
      : drawn;
  const openProblem = (path: string) =>
    setLevel({ type: "file", path }, "@file");
  const isAway = !!useContext(StudioAway);
  /** One press asks for all that failed. */
  const readFailedAgain = () => {
    graph.current?.focus({ preventScroll: true });
    if (statusError) retryStatus();
    if (planError) setPlanTick((tick) => tick + 1);
  };
  const statusFailure = (
    <GraphReadError
      error={
        statusError && `How the code stands could not be read: ${statusError}`
      }
      label="Try again"
      focusTarget={graph}
      retry={readFailedAgain}
    />
  );
  if (!status && isAway)
    return (
      <section
        ref={graph}
        tabIndex={-1}
        className="code-graph-view"
        aria-label="Code graph"
      >
        <WhileUnread />
      </section>
    );
  if (status && !status.indexExists)
    return (
      <section
        ref={graph}
        tabIndex={-1}
        className="code-graph-view"
        aria-label="Code graph"
      >
        <Empty title="The code has not been read yet">
          <p>Once it is, you see here what each file uses and what uses it.</p>
          {statusFailure}
          <ReindexCode
            first
            look="primary"
            statusError={statusError}
            graphSync={status.autoSync}
            onIndexed={retryStatus}
            focusTarget={graph}
            saysAge={false}
          />
        </Empty>
      </section>
    );
  const focusOn = (
    { id, name, file }: FocusTarget,
    direction: "out" | "in",
    depth = level.type === "focus" ? level.depth : 1,
  ) =>
    setLevel({
      type: "focus",
      id,
      name,
      file,
      direction,
      depth,
    });
  const tracePath = (from: FocusTarget, to: string) =>
    setLevel({
      type: "path",
      from: from.id,
      to,
      name: from.name,
      file: from.file,
      depth: level.type === "path" ? level.depth : 6,
    });
  const open = (id: string) => {
    if (id !== selected) goingInto(id);
    if (id.startsWith("plan:")) {
      // Inside a planned item: its parts.
      const item = id.slice(5);
      const title =
        overlay?.planned.find((i) => i.item === item)?.title || item;
      setLevel({ type: "plan", item, title });
    } else if (!data) return;
    else if ("focus" in data) {
      // Opening a declaration in a focus moves the focus to it.
      const node = data.nodes.find((n) => n.id === id);
      if (node) focusOn(node, data.direction === "in" ? "in" : "out");
    } else if ("nodes" in data) {
      const node = data.nodes.find((n) => n.id === id);
      if (node)
        setLevel(
          node.type === "dir"
            ? { type: "folder", dir: node.path }
            : { type: "file", path: node.path },
        );
    } else if (id.startsWith("file:"))
      setLevel({ type: "file", path: id.slice(5) });
  };
  const linksPending = !!data && "linksReady" in data && !data.linksReady;
  // Its direct users are a list: a drawing of them cannot be read.
  const listed = level.type === "focus" && level.depth === 1 ? level : null;
  const shownNode = listed ? listed.id : selected;
  const panelNode =
    drawn && shownNode ? panelFor(data!, drawn, shownNode) : null;
  const onPlanned = (select?: string) => {
    setPlanTick((n) => n + 1);
    if (!select) return;
    // A new item belongs to the open version, even when planning from a
    // finished one. Follow the open plan again.
    if (plan?.version?.status === "finished") {
      setPlanRead(null);
      setPlanVersion("");
    }
    setSelected(select);
  };
  const show = (path: string, id: string) => {
    setLevel({ type: "file", path }, id);
    graph.current?.focus();
  };
  const failed = (status?.counts?.failed ?? 0) + (status?.counts?.partial ?? 0);
  const leftOut = data && "focus" in data && data.leftOut && (
    <p className="muted">{data.leftOut}</p>
  );
  /** What there is to say of whatever is chosen. */
  const aboutIt: Omit<
    ComponentProps<typeof CodeGraphPanel>,
    "selected" | "onOpen"
  > = {
    linksPending: linksPending,
    codeChanges: codeChanges,
    saidRound: `${saidRound} ${codeChanges}`,
    nodes: drawn?.nodes ?? [],
    edges: drawn?.edges ?? [],
    onSelect: setSelected,
    onFocus: focusOn,
    onOpenProblem: openProblem,
    listed: listed?.direction,
    isDrawn: !isList,
    onShowInFile:
      panelNode?.type === "file" ||
      level.type === "focus" ||
      level.type === "path"
        ? show
        : null,
    plan: overlay ? plan : null,
    onVersions: onVersions,
    planItems: (selected && overlay?.byNode.get(selected)?.list) || [],
    planning: {
      isFile: level.type === "file",
      group:
        level.type === "folder"
          ? (dir ?? level.dir)
          : level.type === "file"
            ? level.path
            : "",
      parent:
        level.type === "plan"
          ? { item: level.item, title: level.title }
          : undefined,
      revision: plan && "revision" in plan ? String(plan.revision) : "",
      // Keep the requested version while its overlay is loading.
      version:
        isPlanShown && plan && viewedVersion
          ? {
              id: viewedVersion,
              finished: viewedVersion !== openVersion?.id,
              showOpen: openVersion
                ? () => {
                    setPlanVersion(openVersion.id);
                    // The button goes with the choice it offered.
                    graph.current?.focus({ preventScroll: true });
                  }
                : undefined,
              titles: Object.fromEntries(
                plan.versions.map((v) => [v.id, v.title]),
              ),
            }
          : undefined,
      // Items this level shows, to connect a new or edited one to.
      items: overlay
        ? [
            ...overlay.planned,
            ...[...overlay.byNode.values()].flatMap((n) => n.list),
          ]
        : [],
      onChanged: onPlanned,
      onOpenRecord,
    },
    pathStart: pathStart,
    onPathStart: setPathStart,
    onPath: (to) => pathStart && tracePath(pathStart, to),
  };
  const about = (
    <OneAction>
      <CodeGraphPanel
        {...aboutIt}
        selected={panelNode}
        onOpen={
          selected &&
          ((panelNode?.type === "file" &&
            !(level.type === "file" && selected === "@file")) ||
            (panelNode?.type === "group" && panelNode.node.type === "dir"))
            ? () => open(selected)
            : null
        }
      />
    </OneAction>
  );
  // One line below what it is about; above it where the index fails.
  const indexLine = (saysAge: boolean) => (
    <ReindexCode
      saysAge={saysAge}
      statusError={statusError}
      graphSync={status?.autoSync}
      hideIdle
      isQuiet={!statusError}
      focusTarget={graph}
      onIndexed={onIndexed}
    />
  );
  const index = !initialStatusPending && indexLine(true);
  const failing = statusError && (
    <>
      {statusFailure}
      {index}
    </>
  );
  const planFailure = (
    <GraphReadError
      error={
        planError && `What is planned here could not be read: ${planError}`
      }
      label="Try again"
      focusTarget={graph}
      retry={readFailedAgain}
    />
  );
  /** For a page that says once what could not be read. */
  const codeFailed =
    failing || planError
      ? {
          said: failing || planFailure,
          again: readFailedAgain,
        }
      : null;
  return (
    <section
      ref={graph}
      tabIndex={-1}
      className="code-graph-view"
      aria-label="Code graph"
    >
      <Slot name="where">
        <GraphBreadcrumbs
          level={shownLevel}
          passed={passed}
          graph={graph}
          ready={!!drawn}
          setLevel={setLevel}
          isTitled={isList}
        />
      </Slot>
      {!isList && failing}
      <Slot name="views">
        {(level.type === "file" || level.type === "folder") && isDrawn && (
          <Button bar onClick={() => drawIt(false)}>
            {level.type === "file" ? "As text" : "As a list"}
          </Button>
        )}
        {!isList && (
          <DrawingMenu
            shown={shown}
            onShow={(part) => setShown((old) => ({ ...old, ...part }))}
            plan={plan}
            isReading={!!planShape && planRead?.key !== planKey && !planError}
            drawnOfPlan={overlay?.planned.length}
            version={viewedVersion}
            onVersion={setPlanVersion}
            status={status}
            firstProblem={firstProblem}
            onProblem={openProblem}
          />
        )}
      </Slot>
      {pathStart && (
        <CallPathStart
          start={pathStart}
          onShow={() =>
            setLevel({ type: "file", path: pathStart.file }, pathStart.id)
          }
          onClear={() => setPathStart(null)}
        />
      )}
      {isList ? null : level.type === "folder" || level.type === "file" ? (
        <GraphPages
          kind={level.type}
          page={level.page}
          data={
            data && ("linksReady" in data || "symbols" in data) ? data : null
          }
          onPage={(page) =>
            setLevel(
              level.type === "folder"
                ? { type: "folder", dir: level.dir, page }
                : { type: "file", path: level.path, page },
            )
          }
          error={levelError}
          retry={retryLevel}
          graph={graph}
        />
      ) : (
        <GraphReadError
          error={levelError}
          label="Retry level"
          focusTarget={graph}
          retry={() => {
            graph.current?.focus({ preventScroll: true });
            retryLevel();
          }}
        />
      )}
      {!isList && planFailure}
      {(level.type === "focus" || level.type === "path") && (
        <div className="code-graph-asked">
          {level.type === "focus" && (
            <Segmented
              label="Which way"
              options={[
                ["in", "Who uses it"],
                ["out", "What it uses"],
              ]}
              value={level.direction}
              onChange={(direction) => focusOn(level, direction)}
            />
          )}
          <label className="code-graph-depth">
            {level.type === "path" ? "Maximum calls" : "Links away"}{" "}
            <select
              value={level.depth}
              onChange={(e) =>
                setLevel({ ...level, depth: Number(e.target.value) })
              }
            >
              {Array.from(
                { length: level.type === "path" ? 10 : 4 },
                (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1}
                    {level.type === "focus" && (i ? ", drawn" : ", listed")}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
      )}
      {level.type === "path" && data && "focus" in data && (
        <CallPathResult data={data} to={level.to} onTrace={tracePath} />
      )}
      {!listed && leftOut}
      {!isList && (linksPending || refreshingLinks) && !levelError && (
        <p className="muted" role="status">
          {refreshingLinks
            ? "Refreshing folder links…"
            : "Counting the links between these nodes…"}
        </p>
      )}
      {listed && drawn ? (
        <CodeUses
          key={`${listed.id} ${listed.direction} ${listed.under}`}
          target={listed}
          direction={listed.direction}
          under={listed.under ?? ""}
          onUnder={(folder) =>
            folder
              ? setLevel({ ...listed, under: folder })
              : focusOn(listed, listed.direction)
          }
          listed={amount ?? {}}
          onListed={setListed}
          selected={selected?.startsWith("use:") ? selected : null}
          onSelect={(line) => setSelected(line ?? listed.id)}
          onGo={(to, from) => {
            goingInto(from);
            focusOn(to, listed.direction);
          }}
          onLeave={() => show(listed.file, listed.id)}
          codeChanges={codeChanges}
          notes={
            <>
              {failed > 0 && (
                <p className="muted">
                  {failed === 1 ? "1 file" : `${short(failed)} files`} could not
                  be read whole: a call in there may be missing.
                </p>
              )}
              {leftOut}
            </>
          }
          about={about}
        />
      ) : isFolder ? (
        <OneAction>
          <FolderPage
            key={level.dir}
            dir={level.dir}
            anchor={level.anchor}
            round={round}
            onRead={() => setRowsRead(rowsAsked)}
            codeChanges={codeChanges}
            links={folder}
            overlay={overlay}
            selected={selected}
            isYours={isYours}
            planHere={(shown) => (
              <PlanHere
                key={shown}
                group={shown}
                isFile={false}
                onPlanned={(item, isLast) =>
                  onPlanned(isLast ? "plan:" + item : undefined)
                }
              />
            )}
            about={(item) => (
              <CodeGraphPanel
                {...aboutIt}
                selected={{ type: "plan", item }}
                onOpen={null}
              />
            )}
            foot={!statusError && index}
            codeFailed={codeFailed}
            drift={(rest) =>
              plan?.version ? (
                <PlanDrift
                  plan={plan}
                  codeChanges={codeChanges}
                  onSelect={(id) => onOpenRecord?.(id.replace(/^plan:/, ""))}
                  isAsked
                  rest={rest}
                />
              ) : (
                rest(new Set())
              )
            }
            onSelect={setSelected}
            onGo={(to, from) => {
              if (from !== undefined) goingInto(from);
              setLevel(to);
            }}
            onParts={open}
            onProblem={openProblem}
            onDraw={(beyond) =>
              drawWith({ type: "folder", dir: level.dir }, beyond)
            }
            onOpenRecord={(item) => onOpenRecord?.(item)}
          />
        </OneAction>
      ) : isFile ? (
        <OneAction>
          <FilePage
            key={level.path}
            level={level}
            selected={selected}
            codeChanges={codeChanges}
            round={`${codeChanges} ${planningChanges} ${planTick}`}
            saidRound={`${saidRound} ${codeChanges}`}
            overlay={overlay}
            pathStart={pathStart}
            planHere={
              <PlanHere
                key={level.path}
                group={level.path}
                isFile
                onPlanned={(item, isLast) =>
                  onPlanned(isLast ? "plan:" + item : undefined)
                }
              />
            }
            about={(item) => (
              <CodeGraphPanel
                {...aboutIt}
                selected={{ type: "plan", item }}
                onOpen={null}
              />
            )}
            foot={!statusError && index}
            codeFailed={codeFailed}
            readAgain={indexLine(false)}
            onSelect={(id) => {
              // The line one came for is not that of something else.
              if (level.line && id && id !== selected)
                setLevel({ type: "file", path: level.path }, id);
              else setSelected(id);
            }}
            onGo={setLevel}
            onList={(name, direction) => {
              goingInto(name.id);
              focusOn(name, direction, 1);
            }}
            onPathStart={setPathStart}
            onPath={(to) => pathStart && tracePath(pathStart, to)}
            onProblem={openProblem}
            onFolder={(dir) => setLevel({ type: "folder", dir })}
            onParts={open}
            onLinked={() => onPlanned()}
            onDraw={() =>
              drawWith(
                { type: "file", path: level.path },
                selected?.startsWith("symbol:") ? selected : undefined,
              )
            }
            onOpenRecord={(item) => onOpenRecord?.(item)}
          />
        </OneAction>
      ) : (
        <div className="code-graph-body">
          {drawn && !drawing && isHeld && !holder.last && !holder.error ? (
            <p className="code-graph-loading muted" role="status">
              Reading what holds it…
            </p>
          ) : drawn && !drawing ? (
            <p className="code-graph-loading muted">
              There is too much in here for one drawing. Choose something in the
              list, then draw it with what goes with it.
            </p>
          ) : drawing ? (
            <CodeGraphCanvas
              nodes={drawing.nodes}
              edges={drawing.edges}
              selected={selected}
              shown={isHeld ? boxOfChosen : null}
              reveal={
                level.type === "folder" || level.type === "file"
                  ? (level.anchor ?? null)
                  : null
              }
              showOpen={showOpen}
              planOnly={!!overlay && planOnly}
              onSelect={setSelected}
              onOpen={open}
            />
          ) : levelError || statusError ? null : (
            <GraphLevelLoading
              kind={level.type}
              cancelled={searchCancelled}
              cancel={cancelSearch}
              retry={retryLevel}
              graph={graph}
            />
          )}
          <div className="code-graph-about">{about}</div>
        </div>
      )}
      {data && "focus" in data && !listed && data.more > 0 && (
        <p className="muted">
          {`${data.more}${data.atLeast ? " or more" : ""} more ${data.depth > 1 ? "are within reach" : data.direction === "in" ? "use it directly" : "are used directly"}; not drawn.`}
        </p>
      )}
      {!statusError && !isList && index}
    </section>
  );
}

/** The folders gone through on the way from one down to another below it. */
function foldersBetween(from: string, to: string): string[] {
  const parts = to.split("/"),
    start = from ? from.split("/").length : 0;
  return parts.slice(start).map((_, i) => parts.slice(0, start + i).join("/"));
}
