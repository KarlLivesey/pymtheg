// SPDX-License-Identifier: MIT
// The tools of the plan's list, in the row above it: which records, a field
// that filters as one types, and the rest of the filters in one menu.
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { planKinds } from "../../../src/architecture/schema";
import {
  pastViews,
  viewFilters,
  type PlanList,
  type PlanListView,
} from "../../../src/shared/plan-list";
import { Slot } from "../Slots";
import { IconButton } from "../ui/IconButton";
import { Popover } from "../ui/Popover";
import { alikeStates, oneForEachWord, shownState } from "../ui/state";
import type { PlanFilters, PlanListing } from "./usePlanList";

const views: readonly (readonly [id: PlanListView, title: string])[] = [
  ["all", "All"],
  ["next", "Next"],
  ["attention", "Attention"],
  ["built", "Built"],
];
const kindNames: Record<string, string> = {
  function: "Functions",
  type: "Types",
};

export function PlanTools({
  filters,
  onFilter,
  listing,
  /** What the filters offer, from the last answer that said. */
  offer,
  kindCounts,
  ownerPicker,
  search,
  onSearchKey,
  past,
  onClear,
}: {
  filters: PlanFilters;
  onFilter: (change: Partial<PlanFilters>) => void;
  listing: PlanListing;
  offer: Pick<PlanList, "statuses" | "groups">;
  kindCounts: Record<string, number>;
  ownerPicker: ReactNode;
  search: RefObject<HTMLInputElement | null>;
  onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** An earlier version of the plan is open: nothing is next there. */
  past: boolean;
  onClear: () => void;
}) {
  const { view, query, kind, state, group, owner, conflicts } = filters;
  const { listing: shown, own, pending, error } = listing;
  const total = own ? shown?.head.total : undefined;
  const chosen = [owner, kind, state, group, conflicts].filter(Boolean).length;
  const what = total === 1 ? "record" : "records";
  // One entry for each word: it stands for all the states that are said so.
  const statuses = oneForEachWord(
    state ? [...offer.statuses, state] : offer.statuses,
  );
  return (
    <Slot name="filter">
      <div
        className="segmented plan-which"
        role="group"
        aria-label="Which records"
      >
        {views.map(([id, title]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            disabled={past && !pastViews.includes(id)}
            title={
              past && !pastViews.includes(id)
                ? `What was ${id} in an earlier version of the plan is not kept.`
                : id === "next"
                  ? "What can start comes first, in the version’s order; then the rest, each after what it waits for."
                  : undefined
            }
            onClick={() =>
              onFilter({
                view: id,
                withoutCheck: false,
                withoutQuestions: false,
              })
            }
          >
            {title}
          </button>
        ))}
      </div>
      <input
        className="search"
        data-filter
        title="Filter (/)"
        ref={search}
        enterKeyHint="search"
        aria-keyshortcuts="ArrowDown Enter"
        aria-label="Search architecture"
        placeholder="Filter  /"
        value={query}
        onKeyDown={onSearchKey}
        onChange={(event) => onFilter({ query: event.target.value })}
      />
      <Popover
        name="Filters"
        label={chosen ? `Filters (${chosen})` : "Filters"}
      >
        <select
          aria-label="Record type"
          value={kind}
          onChange={(event) => onFilter({ kind: event.target.value })}
        >
          <option value="">All kinds</option>
          {[
            ...planKinds,
            // Kinds only an imported catalogue has.
            ...["route", "command", "review", "profile", "release"].filter(
              (name) => kindCounts[name],
            ),
          ].map((name) => (
            <option key={name} value={name}>
              {kindNames[name] ?? name}
              {kindCounts[name] ? ` (${kindCounts[name]})` : ""}
            </option>
          ))}
          {!!kindCounts.heading && (
            <option value="heading">
              Document sections ({kindCounts.heading})
            </option>
          )}
          <option value="document">Documents</option>
        </select>
        {viewFilters[view].state && (
          <select
            aria-label="Record status"
            value={
              statuses.find((one) => alikeStates(one).includes(state)) ?? ""
            }
            onChange={(event) => onFilter({ state: event.target.value })}
          >
            <option value="">All statuses</option>
            {statuses.map((name) => (
              <option key={name} value={name}>
                {shownState(name).word}
              </option>
            ))}
          </select>
        )}
        {(offer.groups.length > 0 || group) && (
          <select
            aria-label="Record group"
            value={group}
            onChange={(event) => onFilter({ group: event.target.value })}
          >
            <option value="">All groups</option>
            {offer.groups.map(([name, count]) => (
              <option key={name} value={name}>
                {name} ({count})
              </option>
            ))}
          </select>
        )}
        {ownerPicker}
      </Popover>
      {(query || chosen > 0) && (
        <IconButton label="Clear filters" onClick={onClear}>
          <span aria-hidden="true">×</span>
        </IconButton>
      )}
      <p className="muted count" role="status">
        {total === undefined
          ? pending && !error && !shown
            ? "Reading the plan…"
            : ""
          : view === "next" && total > 0
            ? `${shown!.head.ready} of ${total} can start`
            : total === 0
              ? "No records"
              : `${total.toLocaleString()} ${what}`}
      </p>
    </Slot>
  );
}
