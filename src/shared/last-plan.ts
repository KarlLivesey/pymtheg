// SPDX-License-Identifier: MIT
/** What every answer of Studio says beside itself: whether the plan it is made
 * from is an older one, as the design files cannot be read (design-last-plan.ts). */
export const lastPlanHeader = "x-pymtheg-last-plan";

export interface SaidLastPlan {
  /** Why the design files cannot be read; null when they can. */
  refused: string | null;
  /** They can, and a person has to choose which of two texts goes on. */
  asks: boolean;
  /** They are of a later release: nothing in them is to be mended. */
  isLater: boolean;
  /** Whether there is an earlier plan, which is then shown. */
  shown: boolean;
  /** A higher one was said later. */
  count: number;
}
const longest = 2000;

/** For a header: ASCII, and of a length every browser takes. */
export const writeLastPlan = ({
  refused,
  asks,
  isLater,
  shown,
  count,
}: SaidLastPlan) =>
  encodeURIComponent(
    JSON.stringify([
      count,
      shown,
      asks,
      isLater,
      refused?.slice(0, longest) ?? null,
    ]),
  );
export function readLastPlan(header: string): SaidLastPlan {
  const [count, shown, asks, isLater, refused] = JSON.parse(
    decodeURIComponent(header),
  ) as [number, boolean, boolean, boolean, string | null];
  return { count, shown, refused, asks, isLater };
}
