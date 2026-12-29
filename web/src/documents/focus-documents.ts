// SPDX-License-Identifier: MIT
/** Where one goes on once what had the focus is gone: at the open document,
 * or at the list. */
export function focusDocuments() {
  const at = (part: string) => document.querySelector<HTMLElement>(part);
  (at(".document-top button") ?? at("[data-filter]"))?.focus();
}
