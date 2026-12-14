// SPDX-License-Identifier: MIT
import { nodeKey, type Machine } from "../language/ast.js";
import { declaredEvents } from "./machine-compose.js";
import type { Scalar } from "../shared/operators.js";
import type { Span } from "../shared/identity.js";
import type { ProjectIR } from "../semantic/core.js";
import { compileScalar } from "../shared/scalar-expression.js";
import {
  compiledUpdates,
  domainValid,
  initial,
  replay,
  step,
  type GeneratedModel,
  type State,
  type TraceState,
} from "./model.js";
import {
  livenessVerdicts,
  type LivenessVerdict,
  type ReachableGraph,
} from "./explore-liveness.js";

export type Completion =
  | "complete"
  | "state_budget"
  | "domain_boundary"
  | "cancelled"
  | "timed_out"
  | "engine_error";
export interface PropertyVerdict {
  property: string;
  verdict: "passed" | "violated" | "incomplete" | "no_violation_found";
  /** Present only after successful source replay. Includes the initial state. */
  trace?: TraceState[];
}
interface EventCoverage {
  name: string;
  span: Span;
  /** Requested declaration only. Null means unreachable after a full search. */
  shortestPath?: string[] | null;
  /** Coverage row for each step, or null for a generated operation. */
  shortestPathRows?: (number | null)[];
  enabledStates: number;
  transitionsTaken: number;
}
export interface ExploreResult {
  method: "exhaustive" | "sample";
  completion: Completion;
  properties: PropertyVerdict[];
  /** Eventually rules; judged only by a complete exhaustive search. */
  liveness?: LivenessVerdict[];
  domain: PropertyVerdict;
  /** First reachable deadlock, replayed only when requested. */
  deadlock?: {
    trace: TraceState[];
    events: ReturnType<typeof replay>["events"];
  };
  /** One row per declared event after a complete source machine search. */
  eventCoverage?: EventCoverage[];
  /** Executions across completed sample walks, with no reachability claim. */
  sampledEvents?: Pick<EventCoverage, "name" | "span" | "transitionsTaken">[];
  /** Null when the coordinator terminates a worker before receiving a result. */
  measurements: {
    statesVisited: number;
    transitionsTaken: number;
    depthReached: number;
    samples: number;
  } | null;
  /** Sampler configuration and a deterministic fingerprint of all chosen events. */
  sampling?: {
    seed: string;
    maxSteps: number;
    maxSamples: number;
    fingerprint: string;
  };
  error?: string;
}
export interface ExploreOptions {
  cover?: string;
  deadlockFree?: boolean;
  stateBudget?: number;
}
export interface SampleOptions {
  seed: string;
  maxSteps: number;
  maxSamples: number;
}
export function unresolved(
  model: GeneratedModel,
  method: ExploreResult["method"],
  completion: Completion,
  error?: string,
): ExploreResult {
  return {
    method,
    completion,
    properties: model.properties.map((p) => ({
      property: p.source,
      verdict: "incomplete",
    })),
    ...(model.machine.liveness?.length
      ? {
          liveness: model.machine.liveness.map((l) => ({
            property: l.name,
            verdict: "incomplete" as const,
          })),
        }
      : {}),
    domain: { property: "state-domains", verdict: "incomplete" },
    measurements: null,
    ...(error === undefined ? {} : { error }),
  };
}
function integer(value: number, minimum: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw Error(`${name} must be a safe integer >= ${minimum}`);
}
/** The search's state key: the variables in one fixed (sorted) order, each
 * a self-delimiting type-tagged token, so two states share a key exactly
 * when they hold equal values. Every state of a model has the same
 * variables; a state with others is an engine error. */
export function stateKeyer(model: GeneratedModel): (state: State) => string {
  const names = model.machine.states.map((v) => v.name).sort();
  return (state) => {
    let key = "";
    let count = 0;
    for (const name of names) {
      const value = state[name];
      if (value === undefined && !Object.hasOwn(state, name))
        throw Error(`State lacks variable ${name}`);
      count++;
      key +=
        typeof value === "bigint"
          ? "i" + value.toString() + ","
          : typeof value === "boolean"
            ? value
              ? "T,"
              : "F,"
            : typeof value === "string"
              ? "s" + JSON.stringify(value) + ","
              : "n" + String(value) + ",";
    }
    for (const name in state)
      if (Object.hasOwn(state, name) && --count < 0)
        throw Error(`State has an undeclared variable ${name}`);
    return key;
  };
}

interface EventPlan {
  index: number;
  name: string;
  order: number;
  /** The guard and the event's updates, compiled once. */
  enabled: (state: State) => unknown;
  apply: (state: State) => State;
}
/** Only index an exact equality guard; all other guards retain full evaluation. */
function eventPlans(model: GeneratedModel): (state: State) => EventPlan[] {
  // Event names are the events' identities: a duplicate would make two
  // events run as one, so it is an engine error, never an overwrite.
  const declarations = new Map<string, Machine["events"][number]>();
  for (const e of model.machine.events) {
    if (declarations.has(e.name))
      throw Error(`Duplicate event ${e.name} in the checked model`);
    declarations.set(e.name, e);
  }
  const fallback: EventPlan[] = [];
  // Map keys compare every supported scalar the same way as ==.
  const indexes = new Map<string, Map<Scalar, EventPlan[]>>();
  for (const [order, mapping] of model.events.entries()) {
    const event = declarations.get(mapping.source);
    if (!event) throw Error(`Missing event ${mapping.source}`);
    const plan = {
      index: mapping.index,
      name: event.name,
      order,
      enabled: compileScalar(event.guard),
      apply: compiledUpdates(event),
    };
    const guard = event.guard;
    let name: string | undefined;
    let value: Scalar | undefined;
    if (guard.kind === "binary" && guard.op === "==") {
      if (guard.left.kind === "name" && guard.right.kind === "literal") {
        name = guard.left.name;
        value = guard.right.value;
      } else if (guard.right.kind === "name" && guard.left.kind === "literal") {
        name = guard.right.name;
        value = guard.left.value;
      }
    }
    if (name !== undefined && value !== undefined) {
      let index = indexes.get(name);
      if (!index) indexes.set(name, (index = new Map<Scalar, EventPlan[]>()));
      const bucket = index.get(value) ?? [];
      bucket.push(plan);
      index.set(value, bucket);
    } else fallback.push(plan);
  }
  return (state) => {
    const candidates = [...fallback];
    for (const [name, index] of indexes)
      candidates.push(...(index.get(state[name]!) ?? []));
    candidates.sort((a, b) => a.order - b.order);
    return candidates.filter((p) => p.enabled(state) === true);
  };
}
interface Node {
  values: State;
  event: number;
  parent: number;
  depth: number;
}
function traceTo(nodes: Node[], index: number): TraceState[] {
  const trace: TraceState[] = [];
  while (index >= 0) {
    const node = nodes[index]!;
    trace.push({ values: node.values, event: node.event });
    index = node.parent;
  }
  return trace.reverse();
}
function inspector(
  model: GeneratedModel,
  result: ExploreResult,
  ir?: ProjectIR,
) {
  const invariants = new Map(
    model.machine.invariants.map((p) => [p.name, compileScalar(p.expr)]),
  );
  return (state: State, witness: () => TraceState[]): boolean => {
    const validDomain = domainValid(model.machine, state);
    const failed = result.properties.filter((p) => {
      if (p.verdict === "violated") return false;
      const invariant = invariants.get(p.property);
      if (!invariant) throw Error(`Missing invariant ${p.property}`);
      try {
        return invariant(state) !== true;
      } catch (error) {
        if (validDomain) throw error;
        return false;
      }
    });
    const domainFailed = !validDomain && result.domain.verdict !== "violated";
    if (failed.length || domainFailed) {
      const trace = witness();
      const validation = replay(model, trace, ir);
      if (
        !validation.valid ||
        failed.some((p) => !validation.violated.includes(p.property)) ||
        (domainFailed && !validation.domainViolations.length)
      )
        throw Error(
          `Witness replay failed: ${validation.reason ?? "property disagreement"}`,
        );
      for (const property of [
        ...failed,
        ...(domainFailed ? [result.domain] : []),
      ]) {
        property.verdict = "violated";
        property.trace = trace;
      }
    }
    return validDomain;
  };
}
function finish(result: ExploreResult): ExploreResult {
  for (const property of [...result.properties, result.domain])
    if (property.verdict !== "violated")
      property.verdict =
        result.completion !== "complete"
          ? "incomplete"
          : result.method === "exhaustive"
            ? "passed"
            : "no_violation_found";
  return result;
}

// Expanded bindings and guard branches share their declaration's span.
// Count each transition but only one enabling state per declaration, even
// if several bindings fire there. Generated clock ticks have no declaration.
function eventCounters(model: GeneratedModel, ir?: ProjectIR) {
  const source = ir?.symbols.get(model.machine.id);
  if (!ir || model.flow || source?.kind !== "machine") return;
  const rows: EventCoverage[] = declaredEvents(ir, source).map((event) => ({
    ...event,
    enabledStates: 0,
    transitionsTaken: 0,
  }));
  const bySpan = new Map(
    rows.map((row, index) => [
      nodeKey(row.span),
      { row, index, lastState: -1 },
    ]),
  );
  const byOrder = model.events.map((e) => bySpan.get(nodeKey(e.span)));
  return { rows, byOrder };
}

export function explore(
  model: GeneratedModel,
  options: ExploreOptions = {},
  ir?: ProjectIR,
): ExploreResult {
  const result = unresolved(model, "exhaustive", "complete");
  result.measurements = {
    statesVisited: 0,
    transitionsTaken: 0,
    depthReached: 0,
    samples: 0,
  };
  try {
    const budget = options.stateBudget ?? 1_000_000;
    integer(budget, 1, "stateBudget");
    const enabled = eventPlans(model),
      inspect = inspector(model, result, ir);
    const first = initial(model.machine);
    const coverage = eventCounters(model, ir);
    const required = options.cover
      ? coverage?.rows.find((row) => row.name === options.cover)
      : undefined;
    if (required) required.shortestPath = null;
    const nodes: Node[] = [{ values: first, event: -2, parent: -1, depth: 0 }];
    const keyOf = stateKeyer(model);
    const seen = new Map([[keyOf(first), 0]]);
    // Every transition, kept only when an eventually rule needs the graph.
    const edges: ReachableGraph["edges"] | null = model.machine.liveness?.length
      ? [[]]
      : null;
    result.measurements.statesVisited = 1;
    const valid: boolean[] = [inspect(first, () => traceTo(nodes, 0))];
    if (!valid[0]) result.completion = "domain_boundary";
    search: for (let head = 0; head < nodes.length; head++) {
      if (!valid[head]) continue;
      const node = nodes[head]!;
      const events = enabled(node.values);
      // Deadlocks have one implicit stuttering transition; no new state.
      if (!events.length) {
        result.measurements.transitionsTaken++;
        if (options.deadlockFree && !result.deadlock) {
          const trace = traceTo(nodes, head);
          const check = replay(model, trace, ir, "deadlock");
          if (!check.valid)
            throw Error(`Deadlock replay failed: ${check.reason}`);
          result.deadlock = { trace, events: check.events };
        }
      }
      for (const event of events) {
        const next = event.apply(node.values);
        const counter = coverage?.byOrder[event.order];
        if (coverage && counter) {
          // BFS reaches a shortest enabling prefix first. Include the final
          // event even when it loops back to an already visited state.
          if (counter.row === required && !required.transitionsTaken) {
            const path = [event.name];
            const rows: (number | null)[] = [counter.index];
            for (let i = head; i > 0; i = nodes[i]!.parent) {
              const step = nodes[i]!.event;
              path.push(model.events[step]!.source);
              rows.push(coverage.byOrder[step]?.index ?? null);
            }
            required.shortestPath = path.reverse();
            required.shortestPathRows = rows.reverse();
          }
          counter.row.transitionsTaken++;
          if (counter.lastState !== head) {
            counter.lastState = head;
            counter.row.enabledStates++;
          }
        }
        result.measurements.transitionsTaken++;
        const key = keyOf(next),
          known = seen.get(key);
        if (known !== undefined) {
          edges?.[head]!.push({ event: event.index, to: known });
          continue;
        }
        if (seen.size === budget) {
          result.completion = "state_budget";
          break search;
        }
        const index = nodes.length;
        seen.set(key, index);
        edges?.[head]!.push({ event: event.index, to: index });
        edges?.push([]);
        nodes.push({
          values: next,
          event: event.index,
          parent: head,
          depth: node.depth + 1,
        });
        result.measurements.statesVisited++;
        result.measurements.depthReached = node.depth + 1;
        valid.push(inspect(next, () => traceTo(nodes, index)));
        if (!valid[index]) result.completion = "domain_boundary";
      }
    }
    if (result.completion === "complete") {
      if (edges) result.liveness = livenessVerdicts(model, { nodes, edges });
      if (coverage) result.eventCoverage = coverage.rows;
    }
    return finish(result);
  } catch (error) {
    // An engine failure invalidates all verdicts, including any earlier witnesses.
    return {
      ...unresolved(model, "exhaustive", "engine_error", String(error)),
      measurements: result.measurements,
    };
  }
}

/** FNV-1a seed hashing followed by Mulberry32; all arithmetic is uint32. */
function seedHash(seed: string): number {
  let value = 2166136261;
  for (let i = 0; i < seed.length; i++)
    value = Math.imul(value ^ seed.charCodeAt(i), 16777619);
  return value >>> 0;
}
export function sample(
  model: GeneratedModel,
  options: SampleOptions,
  ir?: ProjectIR,
): ExploreResult {
  const result = unresolved(model, "sample", "complete");
  result.measurements = {
    statesVisited: 0,
    transitionsTaken: 0,
    depthReached: 0,
    samples: 0,
  };
  try {
    if (typeof options.seed !== "string") throw Error("seed must be a string");
    integer(options.maxSteps, 0, "maxSteps");
    integer(options.maxSamples, 1, "maxSamples");
    let rng = seedHash(options.seed),
      fingerprint = 2166136261;
    const random = () => {
      rng = (rng + 0x6d2b79f5) >>> 0;
      let t = Math.imul(rng ^ (rng >>> 15), rng | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const enabled = eventPlans(model),
      inspect = inspector(model, result, ir);
    const keyOf = stateKeyer(model);
    const counters = eventCounters(model, ir);
    const seen = new Set<string>();
    for (let n = 0; n < options.maxSamples; n++) {
      result.measurements.samples++;
      let state = initial(model.machine);
      const trace: TraceState[] = [{ values: state, event: -2 }];
      fingerprint = Math.imul(fingerprint ^ 0xfffffffe, 16777619) >>> 0;
      seen.add(keyOf(state));
      if (!inspect(state, () => [...trace])) {
        result.completion = "domain_boundary";
        continue;
      }
      for (let depth = 1; depth <= options.maxSteps; depth++) {
        const events = enabled(state);
        if (!events.length) {
          // Check the deadlock against the source once. Stuttering leaves
          // this inspected state unchanged for the rest of the walk.
          step(model.machine, state, null);
          result.measurements.transitionsTaken += options.maxSteps - depth + 1;
          result.measurements.depthReached = options.maxSteps;
          for (let i = depth; i <= options.maxSteps; i++)
            fingerprint = Math.imul(fingerprint ^ -1, 16777619) >>> 0;
          break;
        }
        const event = events[Math.floor(random() * events.length)]!;
        state = event.apply(state);
        const counter = counters?.byOrder[event.order];
        if (counter) counter.row.transitionsTaken++;
        trace.push({ values: state, event: event.index });
        fingerprint = Math.imul(fingerprint ^ event.index, 16777619) >>> 0;
        result.measurements.transitionsTaken++;
        result.measurements.depthReached = Math.max(
          result.measurements.depthReached,
          depth,
        );
        seen.add(keyOf(state));
        if (!inspect(state, () => [...trace])) {
          result.completion = "domain_boundary";
          break;
        }
      }
    }
    result.measurements.statesVisited = seen.size;
    if (counters && result.completion === "complete")
      result.sampledEvents = counters.rows.map(
        ({ name, span, transitionsTaken }) => ({
          name,
          span,
          transitionsTaken,
        }),
      );
    result.sampling = {
      ...options,
      fingerprint: fingerprint.toString(16).padStart(8, "0"),
    };
    return finish(result);
  } catch (error) {
    return {
      ...unresolved(model, "sample", "engine_error", String(error)),
      measurements: result.measurements,
    };
  }
}
