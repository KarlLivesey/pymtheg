// SPDX-License-Identifier: MIT
// Applies what each project's analysis delivered as if the projects had been
// analysed one after another in the model's order, whatever order they
// finish in: several run at once in workers, or together in one program.
import type { ParseResult } from "../../types.js";
import type { GroupRun } from "./analysis-group.js";
import type { ReachingNames } from "./assumption-reach.js";

/** One event of a group, in the order its analysis reports it. */
export type GroupEvent =
  | { readonly deliver: [string, ParseResult] }
  | { readonly retract: [string, string] };

/** What the analysis of one group gave. */
export interface GroupResult {
  readonly events: readonly GroupEvent[];
  /** The checkout files its program loaded, and the failed ones it asked for. */
  readonly loaded: Iterable<string> | undefined;
  readonly asked: Iterable<string> | undefined;
  /** The names by which its assumptions reach files (GroupRun.namedBy). */
  readonly names: ReachingNames | undefined;
}

/** Room for every event of one group within its order key. */
const EVENTS_PER_GROUP = 2 ** 21;

/**
 * Takes the result of the group at an index of the model. A valid result of
 * a file with one owner is delivered at once when results are emitted as
 * they come, so a slow early group never holds back the later groups'
 * results in memory; everything else waits for the groups before it.
 */
export function inGroupOrder(
  { model, deliver, retract, loadedBy, askedBy, namedBy }: GroupRun,
  emitting: boolean,
): (index: number, result: GroupResult) => void {
  const pending = new Map<
    number,
    Omit<GroupResult, "events"> & {
      readonly events: readonly (readonly [number, GroupEvent])[];
    }
  >();
  let next = 0;
  const emitsAtOnce = (event: GroupEvent) =>
    "deliver" in event &&
    emitting &&
    event.deliver[1].status !== "failed" &&
    !model.ties.has(event.deliver[0]);
  const apply = (index: number, at: number, event: GroupEvent) => {
    const order = index * EVENTS_PER_GROUP + at;
    if ("retract" in event) retract(...event.retract, order);
    else deliver(...event.deliver, order);
  };
  return (index, { events, loaded, asked, names }) => {
    const rest: [number, GroupEvent][] = [];
    events.forEach((event, at) => {
      if (emitsAtOnce(event)) apply(index, at, event);
      else rest.push([at, event]);
    });
    pending.set(index, { events: rest, loaded, asked, names });
    for (let ready; (ready = pending.get(next)); next++) {
      pending.delete(next);
      for (const [at, event] of ready.events) apply(next, at, event);
      const group = model.groups[next]!;
      if (ready.loaded) loadedBy.set(group, new Set(ready.loaded));
      if (ready.asked) askedBy.set(group, new Set(ready.asked));
      if (ready.names) namedBy.set(group, ready.names);
    }
  };
}
