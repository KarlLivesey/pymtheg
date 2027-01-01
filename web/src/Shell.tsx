// SPDX-License-Identifier: MIT
// The frame of Studio: the rail, one row that says where one is, one row of
// tools, and below them the view with all the room there is. The views fill
// the rows through their slots.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Place } from "./address";
import { IconButton } from "./ui/IconButton";
import { footSigns, placeNames, Rail } from "./Rail";
import { isFocusFree } from "./free-focus";
import { ProjectName } from "./project-name";
import { SlotsContext, type SlotElements } from "./Slots";
import { NoticeLine } from "./ui/Notice";
import { Sheet } from "./ui/Sheet";
import { useToolsRoom } from "./tools-room";
import { useStudioKeys } from "./useStudioKeys";
import "./shell.css";
import "./ui/lower-edge.css";
import { StudioAway, WhileUnread, type Away } from "./StudioAway";

export function Shell({
  project,
  projectTitle,
  place,
  connected,
  away,
  blocked,
  isCovered,
  main,
  foot,
  search,
  end,
  sheet,
  side,
  lower,
  children,
  waits,
  runInDesigns,
  onGo,
  onKeys,
  onSay,
}: {
  project: string;
  projectTitle: string | undefined;
  place: Place;
  /** How many questions wait for whoever is here. */
  waits: number;
  /** How the last check went, where the header has no room to say it. */
  runInDesigns: Parameters<typeof Rail>[0]["run"];
  connected: boolean;
  away: Away | null;
  /** A dialog is open above all of this. */
  blocked: boolean;
  /** `side` is a screen of its own now: nothing behind it is there. */
  isCovered: boolean;
  main: RefObject<HTMLElement | null>;
  foot: Parameters<typeof Rail>[0]["foot"];
  /** The search over everything: the first row keeps its place free. */
  search?: ReactNode;
  /** At the end of the first row: the run, a lost connection, a question. */
  end: ReactNode;
  /** One sheet for all that can be done in the view. */
  sheet: Omit<Parameters<typeof Sheet>[0], "onElement"> | undefined;
  /** A list of its own beside the view (the design files). */
  side: ReactNode;
  /** What stands at the lower edge for a while, the nearest to it last. */
  lower: ReactNode;
  children: ReactNode;
  onGo: (place: Place) => void;
  onKeys: () => void;
  onSay: (as: "feedback" | "question") => void;
}) {
  const [where, setWhere] = useState<HTMLElement | null>(null);
  const [views, setViews] = useState<HTMLElement | null>(null);
  const [filter, setFilter] = useState<HTMLElement | null>(null);
  const [names, setNames] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [last, setLast] = useState<HTMLElement | null>(null);
  const [more, setMore] = useState<HTMLElement | null>(null);
  const tools = useRef<HTMLElement>(null);
  useToolsRoom(tools);
  const [group, setGroup] = useState<HTMLElement | null>(null);
  const [notices, setNotices] = useState<HTMLElement | null>(null);
  const [reads, setReads] = useState<HTMLElement | null>(null);
  const slots = useMemo<SlotElements>(
    () => ({
      where,
      views,
      filter,
      names,
      actions,
      end: last,
      more,
      sheet: group,
      notices,
      lower: reads,
    }),
    [where, views, filter, names, actions, last, more, group, notices, reads],
  );
  // What lies over the view begins where the view does: the tools above it take
  // as many lines as they need, and the view gives up the room for them.
  useLayoutEffect(() => {
    const view = main.current;
    if (!view) return;
    const room = new ResizeObserver(() =>
      view.style.setProperty(
        "--bars-above",
        `${view.getBoundingClientRect().top}px`,
      ),
    );
    room.observe(view);
    return () => room.disconnect();
  }, [main]);
  // Gone to by key, a place is heard by its name and read from its start.
  const [byKey, setByKey] = useState(0);
  useStudioKeys({
    blocked,
    onGo: (to) => {
      onGo(to);
      setByKey((n) => n + 1);
    },
    onKeys,
    onSay,
  });
  useEffect(() => {
    if (byKey) main.current?.focus({ preventScroll: true });
  }, [byKey, main]);
  // What was pressed is gone with the place that held it, as after Back.
  const placeBefore = useRef(place);
  useLayoutEffect(() => {
    if (placeBefore.current === place) return;
    placeBefore.current = place;
    const view = main.current;
    if (view && isFocusFree(view)) view.focus({ preventScroll: true });
  }, [place, main]);
  return (
    <div
      className={`app-shell ${place === "designs" ? "" : "architecture-mode"}`.trim()}
      data-connected={connected}
    >
      <Rail
        project={project}
        title={projectTitle}
        current={place}
        waits={waits}
        run={runInDesigns}
        inert={blocked}
        onGo={onGo}
        foot={foot}
      />
      <div className="stage">
        <header
          className="where"
          inert={blocked || isCovered}
          hidden={isCovered}
        >
          {/* Home's own title says how the project stands. */}
          <h1
            id="place-name"
            className={place === "home" ? "sr-only" : undefined}
          >
            {placeNames[place]}
          </h1>
          <div className="where-slot" ref={setWhere} />
          <div className="where-search">{search}</div>
          {/* A phone has no key for it, and its other places are taken. */}
          <IconButton
            className="where-say"
            label="Say something"
            onClick={() => onSay("feedback")}
          >
            {footSigns.say}
          </IconButton>
          <div className="where-end">
            {/* Cancel comes and goes at the left of what stays. */}
            {end}
          </div>
          <div className="where-more" ref={setMore} />
          {sheet && !sheet.isUnder && (
            <div className="where-more">
              <Sheet {...sheet} onElement={setGroup} />
            </div>
          )}
        </header>
        <section
          ref={tools}
          className="tools"
          aria-label={`${placeNames[place]} tools`}
          inert={blocked || isCovered}
          hidden={isCovered}
        >
          <div className="tools-views" ref={setViews} />
          <div className="tools-filter" ref={setFilter} />
          <div className="tools-names" ref={setNames} />
          <div className="tools-actions" ref={setActions} />
          <div className="tools-end" ref={setLast} />
          {sheet?.isUnder && (
            <div className="tools-end">
              <Sheet {...sheet} onElement={setGroup} />
            </div>
          )}
        </section>
        {side}
        <main
          className="main-workspace"
          inert={blocked || isCovered}
          hidden={isCovered}
          ref={main}
          tabIndex={-1}
          aria-labelledby="place-name"
        >
          <StudioAway value={away}>
            {away?.is === "refusing" && away.isShut ? (
              // No place says more of a project that was never open.
              <WhileUnread />
            ) : (
              <ProjectName value={project}>
                <SlotsContext value={slots}>{children}</SlotsContext>
              </ProjectName>
            )}
          </StudioAway>
        </main>
        {/* At the lower edge: it comes and goes and moves nothing above it. */}
        <NoticeLine onElement={setNotices} />
      </div>
      <div className="lower-edge">
        <div className="lower-reads" ref={setReads} inert={blocked} />
        {lower}
      </div>
    </div>
  );
}
