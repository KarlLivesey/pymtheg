// SPDX-License-Identifier: MIT
// The address of what is shown: `#view=plan&record=plan:R3`. Going to
// another thing is a step the browser's Back takes back; a small thing (a
// filter, a selection) changes the entry there is. The private session token
// is no part of it: api.ts takes it out of the page's address at the start.
export const places = ["home", "plan", "documents", "designs", "code"] as const;
export type Place = (typeof places)[number];

/** A place and what is shown there, by name. */
export type Address = { view: Place } & Partial<Record<string, string>>;

/** What addresses said before there were five places. */
const former: Record<string, Address> = {
  overview: { view: "home" },
  editor: { view: "designs" },
  architecture: { view: "plan" },
  "design-graph": { view: "plan", show: "map" },
  "code-graph": { view: "code" },
};

/** A change of one of these is a small thing. */
const small = new Set([
  "q",
  "kind",
  "state",
  "owner",
  "paths",
  "conflicts",
  "group",
  "without",
  "by",
  "selected",
  "page",
  "layout",
  "tab",
  "rows",
  "tests",
  "named",
  "time",
]);

/** The address a `#…` names, or null for none that Studio knows. */
export function readAddress(hash: string): Address | null {
  const said = Object.fromEntries(new URLSearchParams(hash.replace(/^#/, "")));
  delete said.token;
  const view = said.view ?? "";
  if (Object.hasOwn(former, view)) return { ...said, ...former[view]! };
  return places.includes(view as Place) ? (said as Address) : null;
}

export function writeAddress(address: Address): string {
  const { view, ...rest } = address;
  const said = new URLSearchParams({ view });
  for (const [name, value] of Object.entries(rest))
    if (value && name !== "token") said.set(name, value);
  // Paths and record IDs stay readable.
  return "#" + said.toString().replaceAll("%2F", "/").replaceAll("%3A", ":");
}

/** Whether going from one to the other is a step that Back takes back. */
export function isStep(from: Address | null, to: Address): boolean {
  if (!from) return false;
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].some(
    (name) => !small.has(name) && (from[name] || "") !== (to[name] || ""),
  );
}
