// SPDX-License-Identifier: MIT
// Which of Studio's places is shown, what the views in it are asked to show,
// and its address. A place gone back to shows what it showed last.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Address, Place } from "./address";
import {
  codeAddress,
  codeLevel,
  startPlace,
  type GraphStart,
} from "./code-graph-history";
import {
  atRecord,
  mapAddress,
  mapPosition,
  type DesignPosition,
} from "./design-position";
import { noteShown } from "./search/recent";
import { cameFrom, useAddress, type Ask, type How } from "./useAddress";
import type { RecordAction, RecordRequest } from "./useGraphEditor";

/** What fills the page. Plan is the records view or the map; Documents is
 * the records view too, on its documents. */
export type Shown = "home" | "records" | "map" | "designs" | "code";

export const shownAt = ({ view, show }: Address): Shown =>
  view === "documents" || (view === "plan" && show !== "map")
    ? "records"
    : view === "plan"
      ? "map"
      : view;

export type ViewPart = "form" | "reviews";

/** A view of the records place another screen asks for. */
export interface ViewRequest {
  view: string;
  /** Its filters; without them the view is shown as it was left. */
  filter?:
    | {
        kind?: string;
        state?: string;
        group?: string;
        withoutCheck?: boolean;
        withoutQuestions?: boolean;
      }
    | undefined;
  /** Where in it to go on: the form of the next version, or the reviews. */
  at?: ViewPart | undefined;
  /** Another line of the plan one stays in. */
  line?: string | undefined;
  count: number;
}

const homeOf = (address: Address): Address =>
  address.view === "home" ? address : { view: "home" };
const codeStart = (address: Address): GraphStart =>
  address.view === "code" ? codeLevel(address) : "project";

export function usePlaces() {
  const { ask, here, report, announce, open } = useAddress();
  const place = here.view;
  const [shown, setShown] = useState<Shown>(() => shownAt(ask.address));
  // The records view stays, with its drafts, once it has been opened.
  const [visited, setVisited] = useState(shown === "records");
  if (shown === "records" && !visited) setVisited(true);
  const [code, setCode] = useState<GraphStart>(() => codeStart(ask.address));
  const [design, setDesign] = useState<DesignPosition | null>(() =>
    shown === "map" ? mapPosition(ask.address, ask.more) : null,
  );
  const [home, setHome] = useState<Address>(() => homeOf(ask.address));
  const [openView, setOpenView] = useState<ViewRequest>();
  // Each request to open a record, even the same one again.
  const [openRecord, setOpenRecord] = useState<RecordRequest>();
  // Someone has chosen where to be: a late answer must not move them.
  const chosen = useRef(ask.address.view !== "designs");
  const last = useRef<Partial<Record<Place, Address>>>({});
  const otherLine = useRef("");
  const [onOtherLine] = useState(() => (version: string) => {
    otherLine.current = version;
  });
  // The address someone went on from: a view that had not yet shown it, as
  // it was still loading, must not come back to it.
  const [left, setLeft] = useState(-1);

  // Back, Forward or a typed address: the view it names is asked for it.
  const [asked, setAsked] = useState(ask.count);
  if (asked !== ask.count) {
    setAsked(ask.count);
    const next = shownAt(ask.address);
    setShown(next);
    if (next === "home") setHome(homeOf(ask.address));
    if (next === "code") setCode(codeStart(ask.address));
    if (next === "map") setDesign(mapPosition(ask.address, ask.more));
  }

  // How often someone went somewhere: who waits for an answer can tell
  // whether they are still where they asked.
  const moved = useRef(0);
  useEffect(() => {
    moved.current++;
  }, [ask.count]);

  function show(next: Shown, to: Address, more?: unknown, how?: How) {
    announce(to, more, how);
    chosen.current = true;
    setLeft(ask.count);
    setShown(next);
    moved.current++;
  }
  function openRecords(
    view: string,
    filter?: ViewRequest["filter"],
    at?: ViewPart,
    line?: string,
  ) {
    show(
      "records",
      view === "documents"
        ? line
          ? { view, rev: line }
          : (last.current.documents ?? { view })
        : {
            view: "plan",
            show: showOf(view) ?? (view === "records" ? "" : view),
            rev: line ?? "",
          },
    );
    setOpenView((old) => ({
      view,
      filter,
      at,
      line,
      count: (old?.count ?? 0) + 1,
    }));
  }
  function requestRecord(action: RecordAction) {
    if ("id" in action && !action.action)
      show("records", { view: "plan", record: action.id });
    else {
      chosen.current = true;
      setLeft(ask.count);
      setShown("records");
    }
    setOpenRecord((old) => ({ ...action, count: (old?.count ?? 0) + 1 }));
  }
  const openMap = (position = design, how?: How) =>
    show(
      "map",
      position ? mapAddress(position) : { view: "plan", show: "map" },
      position,
      how,
    );
  function openCode(start?: GraphStart) {
    const before = last.current.code;
    const next = start ?? (before ? codeLevel(before) : "project");
    setCode(next);
    show("code", codeAddress(startPlace(next)));
  }
  /** Goes to a place as it was left; from inside it, to its start. */
  function go(to: Place) {
    // An open form stays: it is left by Cancel or by Back.
    if (place === to) return here.edit ? undefined : open({ view: to });
    const before = last.current[to],
      // Between the plan and its documents one stays in another line of it.
      line = here.rev && here.rev === otherLine.current ? here.rev : undefined;
    if (to === "home") {
      setHome({ view: "home" });
      show("home", { view: "home" });
    } else if (to === "designs")
      show("designs", before ?? last.current.designs ?? { view: "designs" });
    else if (to === "code") openCode();
    else if (to === "documents" || (to === "plan" && line))
      openRecords(
        to === "documents" ? to : "records",
        undefined,
        undefined,
        line,
      );
    else if (before?.show === "map") openMap();
    else openRecords(viewOf(before?.show));
  }

  /** What the shown view shows, as its address. */
  const onShown = (address: Address, more?: unknown, how?: How) => {
    // A view that has just left the screen has nothing to say.
    if (shownAt(address) !== shown) return;
    last.current[address.view] = address;
    noteShown(address);
    report(address, more, how);
  };
  const atHome = useEffectEvent(() => report(home));
  useLayoutEffect(() => {
    if (shown === "home") atHome();
  }, [shown, ask.count, home]);

  // The record stays there behind the code. A refresh may have replaced its
  // button, in which case the focus stays where it is.
  const opener = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (shown === "code") return;
    const button = opener.current;
    opener.current = null;
    if (shown === "records" && button?.isConnected) button.focus();
  }, [shown]);

  // Leaving while a save is in flight must not pull the user back.
  const activeRequest =
    openRecord?.action &&
    (shown !== "records" || (openRecord.action !== "add" && !design))
      ? undefined
      : openRecord;
  const graphEditor = useRef<RecordRequest | undefined>(undefined);
  useLayoutEffect(() => {
    graphEditor.current = activeRequest;
  }, [activeRequest]);

  return {
    ask,
    /** The address still to be shown, if no one has gone on from it. */
    due: left === ask.count ? undefined : ask,
    shown,
    place,
    /** What is shown is the plan's questions. */
    seesQuestions: here.view === "plan" && here.show === "questions",
    visited,
    /** Home itself, or the days behind it. */
    home,
    onHome: setHome,
    chosen,
    code,
    design,
    /** Whether what is shown was opened from the map: its position alone is
     * kept however one goes on. */
    fromMap: cameFrom()?.show === "map",
    openView,
    openRecord: activeRequest,
    go,
    open,
    openRecords,
    requestRecord,
    openMap: () => openMap(),
    /** The way back to the map is the browser's own where one came from it. */
    returnToMap: () => {
      if (cameFrom()?.show === "map") history.back();
      else openMap();
    },
    openCode,
    openDesigns: () => {
      setDesign(null);
      show("designs", { view: "designs" });
    },
    openCodeFrom: (start: GraphStart, from: HTMLButtonElement) => {
      opener.current = from;
      setCode(start);
      show("code", codeAddress(startPlace(start)));
    },
    openRecordFromMap: (action: RecordAction, position: DesignPosition) => {
      setDesign(position);
      requestRecord(action);
    },
    leaveMap: () => setDesign(null),
    recordEdited: (original: string, id: string) =>
      setDesign((position) =>
        position?.stop?.id === original ? atRecord(id) : position,
      ),
    moves: () => moved.current,
    /** `left`: someone went elsewhere meanwhile, and stays there. */
    graphEditorClosed: (request: RecordRequest, id?: string, left = false) => {
      if (graphEditor.current !== request) return;
      const position = id && design ? atRecord(id) : design;
      setDesign(position);
      // The editor took the map's place: this takes the editor's.
      if (!left) openMap(position, "done");
    },
    onShown,
    onOtherLine,
  };
}
export type Places = ReturnType<typeof usePlaces>;
export type { Ask };

/** The records view's own names for its parts, and those in its address. */
const parts: Record<string, string> = {
  versions: "versions",
  questions: "questions",
  history: "changes",
};
export const viewOf = (show: string | undefined) =>
  (show && parts[show]) || "records";
export const showOf = (view: string) =>
  Object.keys(parts).find((show) => parts[show] === view);
