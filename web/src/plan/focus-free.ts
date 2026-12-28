// SPDX-License-Identifier: MIT
/** Whether the focus is nowhere, or on "Look again", which goes once it is known
 * what became of a save. */
export const isFocusFree = () =>
  document.activeElement === document.body ||
  !!document.activeElement?.closest(".not-known");
