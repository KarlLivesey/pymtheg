// SPDX-License-Identifier: MIT
// The plan's list with its tools, beside the record that is open.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  pastViews,
  type PlanList as Answer,
} from "../../../src/shared/plan-list";
import { RecordOwners } from "../RecordOwners";
import { isPlainKey } from "../search-keys";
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
  onClose,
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
  onClose: () => void;
  /** The open record, given its state as its line shows it. */
  children: (rowStatus: string | undefined) => ReactNode;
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
  const isOpen = selected !== undefined;
  useLayoutEffect(() => {
    const list = back.current?.parentElement?.querySelector(".plan-list");
    if (isOpen && !list?.getClientRects().length) back.current?.focus();
  }, [isOpen]);
  let status: string | undefined;
  for (const rows of shown?.pages.values() ?? [])
    status ??= rows.find((row) => row.id === selected)?.status;
  return (
    <div
      className={`architecture-browser plan-records ${selected === undefined ? "record-index" : "record-reader"}`}
      onKeyDown={(event) => {
        // Out of the open record, as its button does.
        const at = event.target as Element;
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !at.closest(".architecture-detail, .architecture-back") ||
          at.closest("input, textarea, select, dialog, [role=dialog]")
        )
          return;
        event.preventDefault();
        onClose();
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
          onClick={onClose}
        >
          ← Back to records
        </button>
      )}
      {children(status)}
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
