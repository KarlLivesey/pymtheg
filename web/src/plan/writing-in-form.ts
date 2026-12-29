// SPDX-License-Identifier: MIT
/** Someone writes in a form above the list, opened before the plan was read
 * perhaps: what comes meanwhile takes neither the focus nor the page. */
export const isWritingInForm = () =>
  !!document.activeElement?.closest(".architecture-import");
