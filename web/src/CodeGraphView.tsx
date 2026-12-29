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
import { CodeGraphSearch } from "./CodeGraphSearch";
import { draw, panelFor } from "./code-graph-draw";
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
import { FileColumns } from "./code/FileColumns";
import { FolderPage } from "./code/FolderPage";
import { PlanHere } from "./code/PlanHere";
import { PlanDrift } from "./CodeGraphPlan";
import type { IsYours } from "./plan/slates";
import { drawnPart } from "./code/drawn-part";
import { Button } from "./ui/Button";
import { Segmented } from "./ui/Segmented";
import type { Address } from "./address";
import type { Ask } from "./useAddress";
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
  } = useGraphLevel(level, codeChanges);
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
  const planKey = JSON.stringify([
    planShape,
    planTick,
    planningChanges,
    codeChanges,
  ]);
  const [planFailed, setPlanFailed] = useState<{
    key: string;
    error: string;
  } | null>(null);
  const planError = planFailed?.key === planKey ? planFailed.error : "";
  useEffect(() => {
    // The plan over the nodes on screen (none when the project has no plan).
    if (!planShape) return;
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
  }, [planKey, planShape]);

  // Of a file that is not in the index there is nothing to draw.
  const isDrawn =
    isDrawingAsked && !(data && "symbols" in data && !data.exists);
  // A file or a folder is read as a list; its drawing is there for who asks
  // for it.
  const file =
    level.type === "file" && data && "symbols" in data && !isDrawn
      ? data
      : null;
  const folder =
    level.type === "folder" && data && "linksReady" in data && !isDrawn
      ? data
      : null;
  // It reads what it shows by itself: the links between its entries may come
  // later, or not at all.
  const isFolder = level.type === "folder" && !isDrawn;
  const isList = !!file || isFolder;
  const isPlanShown = showPlan || isList;
  const overlay = useMemo(
    () =>
      data && isPlanShown && planRead?.shape === planShape && plan?.version
        ? planOverlay(plan, data)
        : null,
    [data, isPlanShown, planRead, planShape, plan],
  );
  const drawn = useMemo(
    () => (data ? draw(data, kinds, overlay) : null),
    [data, kinds, overlay],
  );
  const graph = useRef<HTMLElement>(null);
  // Where what one chose takes the place of the file, the focus goes along.
  // Told by the press: once the row is hidden, nothing says where it was.
  const choseInFile = useRef(false);
  const toFile = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (choseInFile.current && toFile.current?.offsetParent)
      toFile.current.focus();
    choseInFile.current = false;
  }, [selected]);
  const choose = (id: string | null) => {
    choseInFile.current = id !== null;
    setSelected(id);
  };
  const takenPlace = selected === null ? null : (file?.path ?? null);
  /** The button that was pressed goes: the focus stays with the code. */
  const drawIt = (isDrawn: boolean) => {
    setDrawn(isDrawn);
    graph.current?.focus({ preventScroll: true });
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
  // The graph holds focus only until this visit's file detail arrives.
  const [problem, setProblem] = useState<{
    path: string;
    codeChanges: number;
  } | null>(null);
  if (
    problem &&
    (level.type !== "file" ||
      level.path !== problem.path ||
      selected !== "@file" ||
      codeChanges !== problem.codeChanges ||
      levelError ||
      status?.indexExists === false)
  )
    setProblem(null);
  function openProblem(path: string) {
    setLevel({ type: "file", path }, "@file");
    graph.current?.focus({ preventScroll: true });
    setProblem({ path, codeChanges });
  }
  const isAway = !!useContext(StudioAway);
  const statusFailure = (
    <GraphReadError
      error={statusError}
      label="Retry status"
      focusTarget={graph}
      retry={() => {
        graph.current?.focus();
        retryStatus();
      }}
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
  // The page of the folder it is in says so, and leads to it.
  const at = dir ?? (level.type === "folder" ? level.dir : "");
  const isProblemSaid =
    isFolder && failed === 1 && !!firstProblem?.startsWith(at && `${at}/`);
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
    onProblemRead: problem
      ? (section) => {
          setProblem(null);
          if (document.activeElement?.matches(".code-graph-view"))
            section?.focus();
        }
      : null,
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
  const index = !initialStatusPending && (
    <ReindexCode
      statusError={statusError}
      graphSync={status?.autoSync}
      hideIdle
      isQuiet={!statusError}
      focusTarget={graph}
      onIndexed={onIndexed}
    />
  );
  return (
    <section
      ref={graph}
      tabIndex={-1}
      className="code-graph-view"
      onBlur={(event) => {
        if (event.target === event.currentTarget) setProblem(null);
      }}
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
      {statusFailure}
      {statusError && index}
      <Slot name="filter">
        <CodeGraphSearch
          level={shownLevel}
          codeChanges={codeChanges}
          problems={isProblemSaid ? 0 : failed}
          onOpen={(hit) => {
            if (hit.problem) openProblem(hit.file);
            else if (hit.node.type === "file")
              setLevel({ type: "file", path: hit.node.path });
            else setLevel({ type: "file", path: hit.file }, hit.node.id);
          }}
        />
      </Slot>
      <Slot name="views">
        {(level.type === "file" || level.type === "folder") && isDrawn && (
          <Button bar onClick={() => drawIt(false)}>
            As a list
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
      {isFolder ? null : level.type === "folder" || level.type === "file" ? (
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
      <GraphReadError
        error={planError}
        label="Retry plan"
        focusTarget={graph}
        retry={() => {
          graph.current?.focus({ preventScroll: true });
          setPlanTick((tick) => tick + 1);
        }}
      />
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
            round={`${codeChanges} ${planningChanges} ${planTick}`}
            codeChanges={codeChanges}
            links={folder}
            overlay={overlay}
            selected={selected}
            isYours={isYours}
            firstProblem={firstProblem}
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
            foot={index}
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
            onDraw={(beyond) => {
              // The drawing has a part of a large folder: the one it is in.
              if (beyond !== undefined)
                setLevel(
                  { type: "folder", dir: level.dir, anchor: beyond },
                  beyond,
                );
              drawIt(true);
            }}
            onOpenRecord={(item) => onOpenRecord?.(item)}
          />
        </OneAction>
      ) : (
        <div className="code-graph-body">
          {file ? (
            <FileColumns
              key={file.path}
              file={file}
              overlay={overlay}
              selected={selected}
              onSelect={choose}
              onShow={(path, id) => setLevel({ type: "file", path }, id)}
              onFolder={(dir) => setLevel({ type: "folder", dir })}
              onOpen={open}
              onDraw={() => drawIt(true)}
              codeChanges={codeChanges}
            />
          ) : drawn && !drawing && isHeld && !holder.last && !holder.error ? (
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
          <div className="code-graph-about">
            {takenPlace && (
              <div className="file-back">
                <button
                  ref={toFile}
                  type="button"
                  className="text-link"
                  onClick={() => setSelected(null)}
                >
                  ← {takenPlace.slice(takenPlace.lastIndexOf("/") + 1)}
                </button>
                <Button bar onClick={() => drawIt(true)}>
                  Draw it
                </Button>
              </div>
            )}
            {about}
          </div>
        </div>
      )}
      {data && "focus" in data && !listed && data.more > 0 && (
        <p className="muted">
          {`${data.more}${data.atLeast ? " or more" : ""} more ${data.depth > 1 ? "are within reach" : data.direction === "in" ? "use it directly" : "are used directly"}; not drawn.`}
        </p>
      )}
      {!statusError && !isFolder && index}
    </section>
  );
}

/** The folders gone through on the way from one down to another below it. */
function foldersBetween(from: string, to: string): string[] {
  const parts = to.split("/"),
    start = from ? from.split("/").length : 0;
  return parts.slice(start).map((_, i) => parts.slice(0, start + i).join("/"));
}
