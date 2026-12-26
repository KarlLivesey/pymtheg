// SPDX-License-Identifier: MIT
/** What every answer of Studio says beside itself: whether the plan it is made
 * from is an older one, as the design files cannot be read (design-sync.ts). */
export const lastPlanHeader = "x-pymtheg-last-plan";

export interface SaidLastPlan {
  /** Why the design files cannot be read; null when they can. */
  refused: string | null;
  /** Whether there is an earlier plan, which is then shown. */
  shown: boolean;
  /** A higher one was said later. */
  count: number;
}
const longest = 2000;

/** For a header: ASCII, and of a length every browser takes. */
export const writeLastPlan = ({ refused, shown, count }: SaidLastPlan) =>
  encodeURIComponent(
    JSON.stringify([count, shown, refused?.slice(0, longest) ?? null]),
  );
export function readLastPlan(header: string): SaidLastPlan {
  const [count, shown, refused] = JSON.parse(decodeURIComponent(header)) as [
    number,
    boolean,
    string | null,
  ];
  return { count, shown, refused };
}
