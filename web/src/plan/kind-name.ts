// SPDX-License-Identifier: MIT
const names: Record<string, string> = {
  function: "Functions",
  type: "Types",
  heading: "Document sections",
  document: "Documents",
};
/** What the filter calls records of a kind. */
export const kindName = (kind: string) => names[kind] ?? kind;
