// SPDX-License-Identifier: MIT
/** Plain-language names for implementation graph conditions. */
export const statusLabels: Record<string, string> = {
  unlinked: "No code linked",
  missing: "Linked code missing",
  unknown: "Coverage unknown",
  unparsed: "Syntax incomplete — body unknown",
  "declaration-only": "Signature only",
  empty: "Empty body",
  "fail-fast": "Fail-fast stub",
  "body-present": "Body present",
  present: "Body present",
  "plan-changed": "Plan changed",
  "design-changed": "Design changed",
  "design-missing": "Linked design missing",
  "design-unknown": "Current design unknown",
  "code-changed": "Code changed",
  "dependency-changed": "Dependency changed",
};
export function statusText(
  item: {
    statuses?: string[] | undefined;
    status?: string | undefined;
    body?: string | null | undefined;
    kind?: string | undefined;
  },
  compact = false,
) {
  const values = item.statuses?.length
    ? item.statuses
    : [item.status ?? item.body ?? item.kind ?? "unknown"];
  const labels = values.map((s) => statusLabels[s] ?? s);
  return compact && labels.length > 1
    ? `${labels[0]} +${labels.length - 1} more`
    : labels.join(" + ");
}
