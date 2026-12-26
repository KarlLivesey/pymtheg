// SPDX-License-Identifier: MIT
// The plan's list with its tools, beside the record that is open.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  pastViews,
  type PlanList as Answer,
  type PlanListRow,
} from "../../../src/shared/plan-list";
import { RecordOwners } from "../RecordOwners";
import { isPlainKey } from "../search-keys";
import { usePhone } from "../useCompactArchitecture";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Empty";
import { placeLeft } from "./list-place";
import { forView } from "./plan-filters";
import { PlanList } from "./PlanList";
import { PlanTools } from "./PlanTools";
import { usePlanList, type PlanFilters } from "./usePlanList";

const noFilters = {
  query: "",
  kind: "",
  state: "",
  owner: "",
  group: "",
  conflicts: false,
};

const widthKey = "pymtheg.inspector";
const narrowest = 340;
/** The list keeps at least this much beside it. */
const besideIt = 420;
const within = (width: number) =>
  Math.round(
    Math.max(narrowest, Math.min(width, window.innerWidth - besideIt)),
  );
function savedWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey));
    if (width) return within(width);
  } catch {
    // Storage refused: it opens at its usual width.
  }
  return 460;
}

/** The line between the list and the open record, moved by pointer or keys;
 * the width is remembered. */
function Divider({
  width,
  setWidth,
}: {
  width: number;
  setWidth: (width: number) => void;
}) {
  const from = useRef<{ x: number; width: number } | null>(null);
  const keep = (next: number) => {
    setWidth(next);
    try {
      localStorage.setItem(widthKey, String(next));
    } catch {
      // It still holds until the page is left.
    }
  };
  return (
    <div
      className="plan-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the open record"
      aria-valuenow={width}
      aria-valuemin={narrowest}
      aria-valuemax={within(Infinity)}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const start = from.current;
        if (start) setWidth(within(start.width + start.x - event.clientX));
      }}
      onLostPointerCapture={() => {
        from.current = null;
        keep(width);
      }}
      onKeyDown={(event) => {
        const step = { ArrowLeft: 24, ArrowRight: -24 }[event.key];
        if (!step) return;
        event.preventDefault();
        keep(within(width + step));
      }}
    />
  );
}

export function PlanRecords({
  revision,
  past,
  filters: asked,
  onFilter,
  kindCounts,
  changes,
  selected,
  wentBack,
  onOpen,
  onFollow,
  onClose,
  onReturnToMap,
  children,
}: {
  revision: string;
  /** An earlier version of the plan is open. */
  past: boolean;
  filters: PlanFilters;
  onFilter: (change: Partial<PlanFilters>) => void;
  kindCounts: Record<string, number>;
  changes: number;
  selected: string | undefined;
  wentBack: () => boolean;
  onOpen: (id: string, name: string) => void;
  onFollow: (id: string, name: string) => void;
  onClose: () => void;
  /** Where the record was opened from the map. */
  onReturnToMap: (() => void) | undefined;
  /** The open record, given its line. */
  children: (
    row: PlanListRow | undefined,
    offers: { owners: string[]; groups: string[] },
  ) => ReactNode;
}) {
  const filters = forView(asked);
  // What was next or built in an earlier version is not kept.
  const notKept = past && !pastViews.includes(filters.view);
  const [start] = useState(() => placeLeft(filters)?.top ?? 0);
  const listing = usePlanList(
    past ? revision : "",
    !notKept,
    filters,
    `${changes} ${revision}`,
    start,
  );
  const search = useRef<HTMLInputElement>(null);
  const [submitted, setSubmitted] = useState<"Enter" | "ArrowDown" | null>(
    null,
  );
  const { listing: shown, own } = listing;
  const head = shown?.head;
  // Only a page of all records says who owns them and how they stand.
  const [offer, setOffer] = useState<
    Pick<Answer, "revision" | "owners" | "statuses" | "groups">
  >({ revision, owners: [], statuses: [], groups: [] });
  if (
    head &&
    (head.view === "all" || head.view === "built") &&
    offer.owners !== head.owners
  )
    setOffer(head);
  const [ownerQuery, setOwnerQuery] = useState("");
  const { view, query, kind, owner, state, group, conflicts, withoutCheck } =
    filters;
  const narrowed = !!(query || kind || owner || state || group || conflicts);
  const clear = () => {
    setOwnerQuery("");
    onFilter(noFilters);
    search.current?.focus();
  };
  // Where the record takes the place of the list, the focus goes with it.
  const back = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(savedWidth);
  // On what is round it too: what is said there does not lie under a record.
  useLayoutEffect(() => {
    box.current
      ?.closest<HTMLElement>(".architecture-workspace")
      ?.style.setProperty("--inspector", `${width}px`);
  }, [width]);
  const isOpen = selected !== undefined;
  // On a phone the one way back leads where one came from.
  const phone = usePhone();
  const toMap = phone ? onReturnToMap : undefined;
  const leave = toMap ?? onClose;
  useLayoutEffect(() => {
    const list = back.current?.parentElement?.querySelector(".plan-list");
    if (isOpen && !list?.getClientRects().length) back.current?.focus();
  }, [isOpen]);
  // From one record to another, forwards or back, the focus goes along where
  // it was on what is gone.
  const shownBefore = useRef(selected);
  useLayoutEffect(() => {
    if (shownBefore.current === selected) return;
    const heading = box.current?.querySelector<HTMLElement>(
      ".architecture-detail h2",
    );
    if (selected && !heading) return;
    if (shownBefore.current && document.activeElement === document.body)
      heading?.focus({ preventScroll: true });
    shownBefore.current = selected;
  });
  let line: PlanListRow | undefined;
  for (const rows of shown?.pages.values() ?? [])
    line ??= rows.find((row) => row.id === selected);
  return (
    <div
      ref={box}
      className={`architecture-browser plan-records ${selected === undefined ? "record-index" : "record-reader"}`}
      onKeyDown={(event) => {
        // Out of the open record.
        const at = event.target as Element;
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !at.closest(".architecture-detail, .architecture-back") ||
          at.closest("input, textarea, select, dialog, [role=dialog]")
        )
          return;
        event.preventDefault();
        // Beside the list to its line, from where Escape closes it.
        const line = box.current?.querySelector<HTMLElement>(
          ".plan-row[aria-current]",
        );
        if (line?.getClientRects().length) line.focus();
        else leave();
      }}
    >
      <PlanTools
        filters={filters}
        onFilter={onFilter}
        listing={listing}
        offer={offer}
        kindCounts={kindCounts}
        search={search}
        past={past}
        onClear={clear}
        onSearchKey={(event) => {
          if (!isPlainKey(event)) return;
          if (event.key !== "Enter" && event.key !== "ArrowDown") return;
          event.preventDefault();
          setSubmitted(event.key);
        }}
        ownerPicker={
          <RecordOwners
            owners={offer.owners}
            owner={owner}
            query={ownerQuery}
            setQuery={setOwnerQuery}
            choose={(name) => onFilter({ owner: name })}
          />
        }
      />
      <PlanList
        // Another filter begins at its top.
        key={JSON.stringify(filters)}
        listing={listing}
        filters={filters}
        selected={selected}
        search={search}
        submitted={submitted}
        onSubmitted={() => setSubmitted(null)}
        wentBack={wentBack}
        owned={offer.owners.some(([name]) => name !== "unassigned")}
        onOpen={onOpen}
        onFollow={onFollow}
        onClose={onClose}
        onEnter={() =>
          box.current
            ?.querySelector<HTMLElement>(".architecture-detail h2")
            ?.focus()
        }
      >
        {notKept && (
          <Empty title="An earlier version of the plan">
            <p>
              What was {view === "next" ? "to be built next" : "built"} then is
              not kept. Its records are.
            </p>
            <Button onClick={() => onFilter({ ...noFilters, view: "all" })}>
              Show all records
            </Button>
          </Empty>
        )}
        {own && head?.total === 0 && (
          <Nothing
            filters={filters}
            narrowed={narrowed}
            onClear={clear}
            onAll={() => onFilter({ ...noFilters, view: "all" })}
          />
        )}
        {view === "attention" && own && !!head?.withoutCheck && (
          <p className="plan-list-more">
            {withoutCheck
              ? "These do not say when they are done."
              : `${head.withoutCheck.toLocaleString()} ${head.withoutCheck === 1 ? "record does" : "records do"} not say when ${head.withoutCheck === 1 ? "it is" : "they are"} done.`}{" "}
            <button
              type="button"
              className="text-link"
              onClick={() => onFilter({ withoutCheck: !withoutCheck })}
            >
              {withoutCheck ? "Show what is wrong" : "Show them"}
            </button>
          </p>
        )}
      </PlanList>
      {selected !== undefined && (
        <button
          ref={back}
          type="button"
          className="button secondary architecture-back"
          aria-label={
            phone ? `Back to the ${toMap ? "map" : "list"}` : undefined
          }
          onClick={leave}
        >
          {phone ? (
            `← ${toMap ? "Map" : "List"}`
          ) : (
            <>
              <span className="back-words">← Back to records</span>
              <span className="back-sign" aria-hidden="true">
                ×
              </span>
            </>
          )}
        </button>
      )}
      {selected !== undefined && <Divider width={width} setWidth={setWidth} />}
      {children(line, {
        owners: offer.owners.map(([name]) => name),
        groups: offer.groups.map(([name]) => name).filter(Boolean),
      })}
    </div>
  );
}

function Nothing({
  filters: { view },
  narrowed,
  onClear,
  onAll,
}: {
  filters: PlanFilters;
  narrowed: boolean;
  onClear: () => void;
  onAll: () => void;
}) {
  if (narrowed)
    return (
      <Empty title="No record matches these filters">
        <Button onClick={onClear}>Clear filters</Button>
      </Empty>
    );
  const says = {
    all: ["No records yet", "Write the first with New record."],
    next: [
      "Nothing is left to build",
      "Start a version, or plan more records in the open one.",
    ],
    attention: [
      "Nothing needs attention",
      "These checks find gaps; they do not prove that the plan is complete.",
    ],
    built: ["Nothing is built yet", "Link code to a record and it shows here."],
  }[view];
  return (
    <Empty title={says[0]!}>
      <p>{says[1]}</p>
      {view !== "all" && <Button onClick={onAll}>Show all records</Button>}
    </Empty>
  );
}
