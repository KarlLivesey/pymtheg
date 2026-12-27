// SPDX-License-Identifier: MIT
// Plan > Map: the whole plan, with the declarations of the design files, and
// the chosen record beside it.
import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Report } from "../../../src/reporting/report";
import type { Span } from "../../../src/shared/identity";
import type { MapTies, PlanMap as Plan } from "../../../src/shared/plan-map";
import type { SymbolView } from "../../../src/studio/protocol";
import type { Address } from "../address";
import { DesignFocusView, useDesignFocus } from "../DesignFocus";
import {
  atRecord,
  mapAddress,
  mapPosition,
  wholeMap,
  type DesignPosition,
} from "../design-position";
import { DesignSearch } from "../DesignSearch";
import type { IsYours } from "../plan/slates";
import { PlanViews } from "../PlanViews";
import { SaveButton } from "../SaveButton";
import { Slot } from "../Slots";
import { Button } from "../ui/Button";
import type { Ask } from "../useAddress";
import { usePhone } from "../useCompactArchitecture";
import type { RecordAction } from "../useGraphEditor";
import type { ViewRequest } from "../usePlaces";
import { usePanelRead } from "../usePanelRead";
import { courseOfFiles, tiesOfFile } from "./design-files";
import { FileRecord } from "./FileRecord";
import { PlanMap, slateOf, stateOf } from "./PlanMap";
import { StateMark } from "../ui/StateMark";
import "../design-graph.css";
import "./plan-map.css";

export function MapView({
  start,
  ask,
  onShown,
  onOpenView,
  waits,
  isYours,
  recordChanges,
  planningChanges,
  symbols,
  dependencies,
  onOpenRecord,
  onOpenDeclaration,
}: {
  start: DesignPosition | null;
  /** The address the browser asked for last, of any place. */
  ask: Ask;
  onShown: (address: Address, position: DesignPosition) => void;
  /** Another view of the plan. */
  onOpenView: (view: string, filter?: ViewRequest["filter"]) => void;
  /** How many questions wait for whoever is here. */
  waits: number;
  isYours: IsYours;
  recordChanges: number;
  /** A plan or code-link change refreshes the map and the record. */
  planningChanges: number;
  /** The design files' declarations and dependencies, from the latest run. */
  symbols: readonly SymbolView[];
  dependencies: Report["dependencies"];
  /** Opens or creates a planning record and keeps the way back to the map. */
  onOpenRecord: (action: RecordAction, position: DesignPosition) => void;
  /** Opens a declaration of the design files in the design editor. */
  onOpenDeclaration: (span: Span) => void;
}) {
  const [position, setPosition] = useState(start ?? wholeMap);
  const { stop } = position;
  // Back, Forward or a typed address while the map is shown.
  const [asked, setAsked] = useState(ask.count);
  if (asked !== ask.count) {
    setAsked(ask.count);
    if (ask.address.show === "map")
      setPosition(mapPosition(ask.address, ask.more));
  }
  const say = useEffectEvent(() => onShown(mapAddress(position), position));
  useLayoutEffect(() => say(), [position]);

  const read = usePanelRead<Plan>("architecture/plan-map", planningChanges);
  const goesWith = usePanelRead<MapTies>(
    stop ? `architecture/plan-map?record=${encodeURIComponent(stop.id)}` : "",
    planningChanges,
  );
  const record = useDesignFocus(stop ?? undefined, planningChanges);
  // A page of what goes with it can be gone after an edit.
  if (stop && record.data) {
    const { incoming, outgoing } = record.data;
    const backIn = incoming.items.length ? null : incoming.previous,
      backOut = outgoing.items.length ? null : outgoing.previous;
    if (backIn !== null || backOut !== null)
      setPosition({
        ...position,
        stop: {
          ...stop,
          incoming: backIn ?? stop.incoming,
          outgoing: backOut ?? stop.outgoing,
        },
      });
  }
  const declared = useMemo(
    () => symbols.filter(({ kind }) => kind !== "type"),
    [symbols],
  );
  const plan = useMemo(() => {
    if (!read.last || !declared.length) return read.last;
    const { courses, ...rest } = read.last;
    return {
      ...rest,
      courses: [...courses, courseOfFiles(declared, dependencies)],
    };
  }, [read.last, declared, dependencies]);
  const symbol = declared.find(({ id }) => id === position.declaration);
  const ties = useMemo(
    () => (symbol ? tiesOfFile(symbol, declared, dependencies) : goesWith.last),
    [symbol, declared, dependencies, goesWith.last],
  );

  const view = useRef<HTMLElement>(null);
  const phone = usePhone();
  const chosen = stop?.id ?? symbol?.id;
  const inspect = (action: RecordAction) => onOpenRecord(action, position);
  const follow = (id: string) => setPosition(atRecord(id));
  const choose = (id: string) =>
    declared.some((one) => one.id === id)
      ? setPosition({ stop: null, declaration: id })
      : follow(id);
  /** The way out: the focus goes to the record one came from. */
  const cameFrom = useRef<string>(undefined);
  const showWhole = () => {
    cameFrom.current = chosen;
    setPosition(wholeMap);
  };
  useLayoutEffect(() => {
    const from = cameFrom.current;
    cameFrom.current = undefined;
    if (from === undefined) return;
    const slate = view.current?.querySelector<HTMLElement>(slateOf(from));
    (slate ?? view.current)?.focus({ preventScroll: true });
  }, [position]);

  const views = (
    <PlanViews
      current="map"
      waits={waits}
      onChoose={(next) => (next === "map" ? showWhole() : onOpenView(next))}
    />
  );
  const addModule = (look: "primary" | "secondary") => (
    <SaveButton look={look} onClick={() => inspect({ action: "add-module" })}>
      Add module
    </SaveButton>
  );
  if (plan && !plan.courses.length)
    return (
      <section
        ref={view}
        tabIndex={-1}
        className="map-view"
        aria-label="Map of the plan"
      >
        {views}
        <div className="design-start">
          <h2>Start with a module</h2>
          <p>
            Give one part of your application a name. Then add its functions and
            connect them to show which ones call each other.
          </p>
          {addModule("primary")}
        </div>
      </section>
    );

  const shownTies = ties?.id === chosen ? ties : undefined;
  const own = goesWith.last?.own;
  const tiesError = symbol ? "" : goesWith.error;
  const place = chosen !== undefined && (
    <div className="map-about">
      {shownTies && <About ties={shownTies} />}
      {tiesError ? (
        <span role="alert">
          What goes with it could not be read{shownTies && " again"}:{" "}
          {tiesError}{" "}
          <button type="button" className="text-link" onClick={goesWith.retry}>
            Try again
          </button>
        </span>
      ) : (
        !shownTies && <span role="status">Reading what goes with it…</span>
      )}
      <button type="button" className="text-link" onClick={showWhole}>
        {phone ? "← Map" : "Whole plan"}
      </button>
    </div>
  );
  return (
    <section
      ref={view}
      tabIndex={-1}
      className="map-view"
      aria-label="Map of the plan"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          chosen === undefined ||
          !(event.target as Element).closest(".plan-map, .design-focus") ||
          (event.target as Element).closest("dialog")
        )
          return;
        event.preventDefault();
        showWhole();
      }}
    >
      {views}
      {phone ? place : <Slot name="where">{place}</Slot>}
      <Slot name="filter">
        <DesignSearch follow={follow} planningChanges={recordChanges} />
      </Slot>
      <Slot name="actions">{addModule("secondary")}</Slot>
      {read.error && (
        <p role="alert" className="message">
          {plan
            ? "The plan could not be read again; this is how it was before."
            : "The plan could not be read."}{" "}
          {read.error} <Button onClick={read.retry}>Try again</Button>
        </p>
      )}
      <div className="map-and-record">
        {plan ? (
          <div className="map-scroll">
            {(plan.builtUnknown || plan.unread) && (
              <p className="map-unknown">
                {plan.builtUnknown
                  ? "Which records are built is not known: the code was not read yet."
                  : `Where code and plan have come apart is not known: ${plan.unread}`}
              </p>
            )}
            <PlanMap
              plan={plan}
              chosen={chosen}
              ties={shownTies}
              isYours={isYours}
              onChoose={choose}
              onOpen={(id) => inspect({ id })}
              onList={(group) =>
                onOpenView("records", group ? { group } : undefined)
              }
            />
          </div>
        ) : (
          !read.error && <p role="status">Reading the plan…</p>
        )}
        {stop && (
          <DesignFocusView
            key={stop.id}
            graph={view}
            stop={stop}
            read={record}
            follow={follow}
            move={(next) => setPosition({ ...position, stop: next })}
            open={inspect}
            state={own && <StateMark state={stateOf(own, isYours)} />}
          />
        )}
        {symbol && ties && (
          <FileRecord
            symbol={symbol}
            ties={ties}
            onChoose={choose}
            onOpen={() => onOpenDeclaration(symbol.span)}
          />
        )}
      </div>
    </section>
  );
}

/** What the lines say, and how many there are of each kind. */
function About({ ties: { title, counts, ties } }: { ties: MapTies }) {
  const kinds = (
    [
      ["needs", "needs"],
      ["neededBy", "needed by"],
      ["linked", "connected with"],
    ] as const
  ).filter(([how]) => counts[how] > 0);
  return (
    <>
      <span>
        {kinds.length ? "What goes with" : "Nothing is connected with"}{" "}
        <strong>{title}</strong>
      </span>
      {kinds.map(([how, word]) => {
        const drawn = ties.filter((tie) => tie.how === how).length;
        return (
          <span key={how} className="map-key">
            <svg className="map-lines" width="22" height="6" aria-hidden="true">
              <g className={how}>
                <path d="M0 3H18" />
                <circle cx="18" cy="3" r="3" />
              </g>
            </svg>
            {word} {counts[how].toLocaleString("en")}
            {drawn < counts[how] && `, ${drawn} of them shown`}
          </span>
        );
      })}
    </>
  );
}
