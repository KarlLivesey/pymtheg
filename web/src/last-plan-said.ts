// SPDX-License-Identifier: MIT
// What the server's answers last said of the plan they are made from: that it
// is an older one, as the design files cannot be read. Every answer says it
// (api.ts), so it is never left to an event that may not come.
import { readLastPlan, type SaidLastPlan } from "../../src/shared/last-plan";

let said: SaidLastPlan = {
  refused: null,
  asks: false,
  isLater: false,
  shown: true,
  count: 0,
};
const listeners = new Set<() => void>();

/** Takes over what an answer said; one that was overtaken says nothing. */
export function noteLastPlan(header: string | null) {
  if (header === null) return;
  const now = readLastPlan(header);
  if (now.count <= said.count) return;
  said = now;
  for (const listener of listeners) listener();
}
export const lastPlanSaid = () => said;
export function onLastPlan(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
