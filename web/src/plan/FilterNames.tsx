// SPDX-License-Identifier: MIT
// What the plan's list is filtered by, each by its name, and each taken off by
// itself: nobody opens the menu to see why a record is not there.
import type { MouseEvent } from "react";
import { Slot } from "../Slots";
import { shownListed } from "../ui/state";
import { kindName } from "./kind-name";
import type { PlanFilters } from "./usePlanList";
import "./filter-names.css";

export function FilterNames({
  filters: { query, kind, state, group, owner, conflicts },
  hasText,
  onFilter,
  onClear,
}: {
  filters: PlanFilters;
  /** The text one looks for is out of sight: it has a name here too. */
  hasText: boolean;
  onFilter: (change: Partial<PlanFilters>) => void;
  /** Takes all of it off, the text as well; none where the menu has that. */
  onClear: (() => void) | undefined;
}) {
  const names: [name: string, off: Partial<PlanFilters>][] = [];
  if (hasText && query) names.push([`“${query}”`, { query: "" }]);
  if (kind) names.push([kindName(kind), { kind: "" }]);
  if (state) names.push([shownListed(state).word, { state: "" }]);
  if (group) names.push([group, { group: "" }]);
  if (owner) names.push([owner, { owner: "" }]);
  if (conflicts) names.push(["ID used more than once", { conflicts: false }]);
  const canClear = onClear && (names.length > 0 || !!query);
  if (!names.length && !canClear) return null;
  const takeOff = (
    { currentTarget: name }: MouseEvent<HTMLElement>,
    off: Partial<PlanFilters>,
  ) => {
    // It goes with the press: the focus goes to the next one, or the filter.
    const next = (name.nextElementSibling ??
      name.previousElementSibling) as HTMLElement | null;
    const filter = name
      .closest(".tools")
      ?.querySelector<HTMLElement>(".tools-filter .popover > button");
    (next?.matches(".filter-name") ? next : filter)?.focus();
    onFilter(off);
  };
  return (
    <Slot name="names">
      <div
        className="filter-names"
        role="group"
        aria-label="What it is filtered by"
      >
        {names.map(([name, off]) => (
          <button
            key={Object.keys(off)[0]}
            type="button"
            className="filter-name"
            aria-label={`Take the filter off: ${name}`}
            onClick={(event) => takeOff(event, off)}
          >
            <span title={name}>{name}</span> <span aria-hidden="true">×</span>
          </button>
        ))}
        {canClear && (
          <button type="button" className="text-link" onClick={onClear}>
            Clear filters
          </button>
        )}
      </div>
    </Slot>
  );
}
