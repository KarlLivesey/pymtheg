// SPDX-License-Identifier: MIT
// The filters of the plan's list and their place in the address.
import { planListViews, viewFilters } from "../../../src/shared/plan-list";
import type { Address } from "../address";
import type { PlanFilters } from "./usePlanList";

export const everyRecord: PlanFilters = {
  view: "all",
  query: "",
  kind: "",
  state: "",
  owner: "",
  group: "",
  conflicts: false,
  withoutCheck: false,
  withoutQuestions: false,
};

/** The filters without those that do nothing in the view. */
export function forView(filters: PlanFilters): PlanFilters {
  const acts = viewFilters[filters.view];
  return {
    ...filters,
    state: acts.state ? filters.state : "",
    conflicts: !!acts.conflicts && filters.conflicts,
    withoutCheck: !!acts.withoutCheck && filters.withoutCheck,
    withoutQuestions: !!acts.withoutQuestions && filters.withoutQuestions,
  };
}

export const filtersAt = (address: Address): PlanFilters =>
  forView({
    view: planListViews.find((view) => view === address.show) ?? "all",
    query: address.q ?? "",
    kind: address.kind ?? "",
    state: address.state ?? "",
    owner: address.owner ?? "",
    group: address.group ?? "",
    conflicts: address.conflicts === "1",
    withoutCheck: address.without === "check",
    withoutQuestions: address.without === "questions",
  });

export const addressOf = (filters: PlanFilters): Partial<Address> => ({
  show: filters.view === "all" ? "" : filters.view,
  q: filters.query,
  kind: filters.kind,
  state: filters.state,
  owner: filters.owner,
  group: filters.group,
  conflicts: filters.conflicts ? "1" : "",
  without: filters.withoutCheck
    ? "check"
    : filters.withoutQuestions
      ? "questions"
      : "",
});
