// SPDX-License-Identifier: MIT
// Plan > Map: the whole plan, with the declarations of the design files, and
// the chosen record beside it.
import {
  useContext,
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
import { useNarrow, usePhone } from "../useCompactArchitecture";
import type { RecordAction } from "../useGraphEditor";
import type { ViewRequest } from "../usePlaces";
import { usePanelRead } from "../usePanelRead";
import { courseOfFiles, tiesOfFile } from "./design-files";
import { FileRecord } from "./FileRecord";
import { LinesKey, LooksKey } from "./MapKey";
import { howItStands } from "../ui/state";
import { PlanMap, slateOf } from "./PlanMap";
import { Empty } from "../ui/Empty";
import { StateMark } from "../ui/StateMark";
import "../design-graph.css";
import "./plan-map.css";
import { StudioAway, WhileUnread } from "../StudioAway";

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
  onFirstRecord,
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
  /** Begins the first record of an empty plan, in its line. */
  onFirstRecord: () => void;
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
  const phone = usePhone(),
    narrow = useNarrow();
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
    // It had taken the map's place, and that begins at its top again.
    if (narrow) slate?.scrollIntoView({ block: "center" });
  }, [position, narrow]);

  // Without room beside the map the record takes its place once it is read:
  // the focus goes along, and with it the keys that lead back.
  const shownRecord = record.last?.id;
  useLayoutEffect(() => {
    const page = view.current,
      map = page?.querySelector<HTMLElement>(".map-scroll");
    if (chosen === undefined || !map || map.offsetParent) return;
    const at = document.activeElement;
    if (at === document.body || map.contains(at))
      (
        page!.querySelector<HTMLElement>(".design-focus h2[tabindex]") ?? page!
      ).focus({ preventScroll: true });
  }, [chosen, shownRecord]);

  const isAway = !!useContext(StudioAway);
  const views = (
    <PlanViews
      current="map"
      waits={waits}
      onChoose={(next) => (next === "map" ? showWhole() : onOpenView(next))}
    />
  );
  const addModule = (
    <SaveButton onClick={() => inspect({ action: "add-module" })}>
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
        <Slot name="actions">{addModule}</Slot>
        <Empty title="Nothing to draw yet">
          <p>The map draws itself from the records and what they need.</p>
          <SaveButton look="primary" onClick={onFirstRecord}>
            Write the first record
          </SaveButton>
        </Empty>
      </section>
    );

  const shownTies = ties?.id === chosen ? ties : undefined;
  const own = goesWith.last?.own;
  const whole = (
    <button type="button" className="text-link" onClick={showWhole}>
      {phone ? "← Map" : "Whole plan"}
    </button>
  );
  const tiesError = symbol ? "" : goesWith.error;
  const place =
    chosen === undefined ? (
      plan && <LooksKey plan={plan} isYours={isYours} />
    ) : (
      <div className="map-about">
        {phone && whole}
        {/* What the lines say: on a phone the map with them is not seen. */}
        {shownTies && !phone && <LinesKey ties={shownTies} />}
        {tiesError ? (
          <span role="alert">
            What goes with it could not be read{shownTies && " again"}:{" "}
            {tiesError}{" "}
            <button
              type="button"
              className="text-link"
              onClick={goesWith.retry}
            >
              Try again
            </button>
          </span>
        ) : (
          !shownTies && <span role="status">Reading what goes with it…</span>
        )}
        {!phone && whole}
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
          !(
            event.target === event.currentTarget ||
            (event.target as Element).closest(".plan-map, .design-focus")
          ) ||
          (event.target as Element).closest("dialog")
        )
          return;
        event.preventDefault();
        showWhole();
      }}
    >
      {views}
      {narrow && place}
      <Slot name="filter">
        <DesignSearch follow={follow} planningChanges={recordChanges} />
        {!narrow && place}
      </Slot>
      <Slot name="actions">{addModule}</Slot>
      {read.error && (plan || !isAway) && (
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
              // What was looked for in the list before would hide them.
              onList={(group) => onOpenView("records", group ? { group } : {})}
            />
          </div>
        ) : (
          <WhileUnread>
            {!read.error && <p role="status">Reading the plan…</p>}
          </WhileUnread>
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
            state={own && <StateMark state={howItStands(own, isYours)} />}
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
