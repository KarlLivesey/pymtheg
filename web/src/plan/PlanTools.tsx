// SPDX-License-Identifier: MIT
// The tools of the plan's list, in the row above it: what one asks of it, a
// field that finds as one types, the filters in one menu, and the names of those
// that are chosen.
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
import { Menu } from "../ui/Menu";
import { Popover } from "../ui/Popover";
import { oneForEachWord, sameWord, shownListed } from "../ui/state";
import { FilterNames } from "./FilterNames";
import { kindName } from "./kind-name";
import type { PlanFilters, PlanListing } from "./usePlanList";
import { usePhone } from "../useCompactArchitecture";

/** What one asks of the list. Home has the same two lists by the same names. */
const questions: readonly {
  id: PlanListView;
  title: string;
  about?: string;
}[] = [
  { id: "all", title: "All records" },
  {
    id: "next",
    title: "Next to build",
    about: "What waits for you, then what you can begin with",
  },
  {
    id: "attention",
    title: "Needs attention",
    about: "What changed, and what is to be decided",
  },
  { id: "built", title: "Done" },
];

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
  const phone = usePhone();
  const { view, query, kind, state, group, owner, conflicts } = filters;
  const { listing: shown, own } = listing;
  const total = own ? shown?.head.total : undefined;
  const chosen = [owner, kind, state, group, conflicts].filter(Boolean).length;
  const what = total === 1 ? "record" : "records";
  // One entry for each word: it stands for all the states that are said so.
  // Of an earlier plan that says nothing of how a record stood (isStateKept).
  const there = offer.statuses.filter((one) => !past || one !== "proposed");
  const statuses = oneForEachWord(state ? [...there, state] : there);
  const asked = chosen + (query ? 1 : 0);
  const found =
    total === undefined
      ? ""
      : view === "next" && total > 0
        ? `${shown!.head.ready} of ${total} can begin`
        : total === 0
          ? "No records"
          : `${total.toLocaleString()} ${what}`;
  const field = (
    <input
      className="search"
      data-filter
      title="Find in the plan (/)"
      ref={search}
      enterKeyHint="search"
      aria-keyshortcuts="ArrowDown Enter"
      aria-label="Find in the plan"
      placeholder={phone ? "Find in the plan" : "Find in the plan  /"}
      value={query}
      onKeyDown={onSearchKey}
      onChange={(event) => onFilter({ query: event.target.value })}
    />
  );
  const ask = (id: PlanListView) =>
    onFilter({
      view: id,
      withoutCheck: false,
      withoutQuestions: false,
      byRecord: false,
      cause: "",
    });
  // What was next or built then is not kept.
  const offered = questions.filter(({ id }) => !past || pastViews.includes(id)),
    asks = questions.find(({ id }) => id === view)!;
  const which = phone ? (
    <div className="plan-which">
      <Menu
        label={asks.title}
        ariaLabel={`Which records: ${asks.title}`}
        className="button secondary in-bar"
        isLeft
        items={offered.map(({ id, title, about }) => ({
          ...{ id, label: title, about, isChosen: id === view },
          onSelect: () => ask(id),
        }))}
      />
    </div>
  ) : (
    <div className="plan-which" role="group" aria-label="Which records">
      {offered.map(({ id, title, about }) => (
        <button
          key={id}
          type="button"
          aria-current={view === id ? "true" : undefined}
          title={about}
          data-words={title}
          onClick={() => ask(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
  return (
    <>
      <Slot name="views">{which}</Slot>
      <Slot name="filter">
        {!phone && field}
        {/* On a phone the text is in it too: one sign beside the question. */}
        <Popover
          name="Filter"
          isWide={phone}
          {...(phone
            ? {
                ariaLabel: asked ? `Filter, ${asked} chosen` : "Filter",
                label: (
                  <span className="filter-sign">
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                      <path d="M1.8 2.5h12.4L9.6 8v5.2l-3.2-1.7V8z" />
                    </svg>
                    {asked > 0 && <span aria-hidden="true">{asked}</span>}
                  </span>
                ),
              }
            : { label: "Filter" })}
        >
          {phone && field}
          {phone && asked > 0 && (
            <IconButton label="Clear filters" onClick={onClear}>
              <span aria-hidden="true">×</span>
            </IconButton>
          )}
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
                {kindName(name)}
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
              value={(state && sameWord(state, statuses)) || ""}
              onChange={(event) => onFilter({ state: event.target.value })}
            >
              <option value="">All statuses</option>
              {statuses.map((name) => (
                <option key={name} value={name}>
                  {shownListed(name).word}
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
          {phone && (
            <p className="muted" aria-hidden="true">
              {found}
            </p>
          )}
        </Popover>
        <p className="muted count" role="status">
          <span>{found}</span>
        </p>
      </Slot>
      <FilterNames
        filters={filters}
        hasText={phone}
        onFilter={onFilter}
        onClear={phone ? undefined : onClear}
      />
    </>
  );
}
