// SPDX-License-Identifier: MIT
// What a version does not have yet, for who adds to it: the first records that
// are still to do, and in words what else there is.
import type { FoundOutside } from "../../../src/shared/search-found";
import { recordRow } from "../search/found-rows";
import type { Likely } from "../search/RecordField";
import { usePanelRead } from "../usePanelRead";

export function useOutsideVersion(
  /** Empty while nobody adds. */
  version: string,
  round: number,
): { likely: Likely; hint: string; isRead: boolean } {
  const { last, error } = usePanelRead<FoundOutside>(
    version && `search?in=records&notInVersion=${encodeURIComponent(version)}`,
    round,
  );
  if (!last) return { likely: [], hint: error ?? "", isRead: false };
  const { items, total, settled } = last,
    more = total - items.length;
  return {
    likely: [[`Not in ${version} yet`, items.map(recordRow)]],
    hint: more
      ? `and ${more.toLocaleString("en")} more`
      : total
        ? ""
        : settled
          ? `What is not in ${version} is done or was dropped.`
          : `All of the plan is in ${version}.`,
    isRead: true,
  };
}
