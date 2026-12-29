// SPDX-License-Identifier: MIT
import { flushSync } from "react-dom";

const seen = (what: string) =>
  [...document.querySelectorAll<HTMLElement>(what)].find(
    (one) => one.getClientRects().length > 0,
  );

/** To the search over everything. */
export const toSearch = () => seen(".search-open")?.click();

/** To the text of the filter that is shown, which a phone has behind a sign.
 * False where there is none. */
export function toFilter(): boolean {
  const sign = seen(".filter-sign")?.closest("button");
  if (sign && !seen("[data-filter]")) flushSync(() => sign.click());
  const field = seen("[data-filter]");
  field?.focus();
  return !!field;
}
