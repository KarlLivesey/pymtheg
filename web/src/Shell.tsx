// SPDX-License-Identifier: MIT
// The frame of Studio: the rail, one row that says where one is, one row of
// tools, and below them the view with all the room there is. The views fill
// the rows through their slots.
import { StudioAway } from "./StudioAway";
import {
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Place } from "./address";
import { IconButton } from "./ui/IconButton";
import { footSigns, placeNames, Rail } from "./Rail";
import { SlotsContext, type SlotElements } from "./Slots";
import { NoticeLine } from "./ui/Notice";
import { Sheet } from "./ui/Sheet";
import { useStudioKeys } from "./useStudioKeys";
import "./shell.css";

export function Shell({
  project,
  projectTitle,
  place,
  connected,
  onAskAgain,
  blocked,
  isCovered,
  main,
  foot,
  search,
  end,
  sheet,
  side,
  children,
  waits,
  onGo,
  onKeys,
  onSay,
}: {
  project: string;
  projectTitle: string | undefined;
  place: Place;
  /** How many questions wait for whoever is here. */
  waits: number;
  connected: boolean;
  /** Asks Studio again; null while it answers. */
  onAskAgain: (() => void) | null;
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
  /** One sheet for all that can be done in the view: on a phone. */
  sheet: Omit<Parameters<typeof Sheet>[0], "onElement"> | undefined;
  /** A list of its own beside the view (the design files). */
  side: ReactNode;
  children: ReactNode;
  onGo: (place: Place) => void;
  onKeys: () => void;
  onSay: (as: "feedback" | "question") => void;
}) {
  const [where, setWhere] = useState<HTMLElement | null>(null);
  const [views, setViews] = useState<HTMLElement | null>(null);
  const [filter, setFilter] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [last, setLast] = useState<HTMLElement | null>(null);
  const [group, setGroup] = useState<HTMLElement | null>(null);
  const [run, setRun] = useState<HTMLElement | null>(null);
  const [notices, setNotices] = useState<HTMLElement | null>(null);
  const slots = useMemo<SlotElements>(
    () => ({
      where,
      views,
      filter,
      actions,
      end: last,
      sheet: group,
      run,
      notices,
    }),
    [where, views, filter, actions, last, group, run, notices],
  );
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
            <div className="run-slot" ref={setRun} />
            {end}
          </div>
        </header>
        <section
          className="tools"
          aria-label={`${placeNames[place]} tools`}
          inert={blocked || isCovered}
          hidden={isCovered}
        >
          <div className="tools-views" ref={setViews} />
          <div className="tools-filter" ref={setFilter} />
          <div className="tools-actions" ref={setActions} />
          <div className="tools-end" ref={setLast} />
          {sheet && (
            <div className="tools-sheet">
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
          <StudioAway value={onAskAgain}>
            <SlotsContext value={slots}>{children}</SlotsContext>
          </StudioAway>
        </main>
        {/* At the lower edge: it comes and goes and moves nothing above it. */}
        <NoticeLine onElement={setNotices} />
      </div>
    </div>
  );
}
