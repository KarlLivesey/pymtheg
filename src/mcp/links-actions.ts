// SPDX-License-Identifier: MIT
/** The requirement_links actions: the arguments each takes (beyond wait,
 * section, limit and noSync), and which of them write. Shared by the tool,
 * which refuses other arguments, and its worker, whose messages name them. */
export const linkActionInputs: Readonly<Record<string, readonly string[]>> = {
  requirement: ["id", "title", "text", "owner"],
  add: ["record", "selector", "note", "links"],
  remove: ["link", "expectedTarget"],
  refresh: ["link", "to", "expectedTarget"],
  list: ["record", "symbol", "file"],
  check: ["allowMoved"],
  requirements_for: ["symbol", "file", "impact", "depth"],
  unlinked: ["symbols", "symbolLimit"],
  candidates: ["record", "after"],
  history: [],
  difference: ["link"],
};
export const linkWriteActions: ReadonlySet<string> = new Set([
  "requirement",
  "add",
  "remove",
  "refresh",
]);
