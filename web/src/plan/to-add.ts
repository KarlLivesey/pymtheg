// SPDX-License-Identifier: MIT
/** The focus goes to "Add…" of a record where what it was on is gone: from
 * there it can be said again. */
export const toAdd = (record: Element | null | undefined) =>
  record?.querySelector<HTMLElement>(".record-add button")?.focus();
