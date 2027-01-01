// SPDX-License-Identifier: MIT
import type { Limit, Taken } from "../shared/taken.js";
import { askedOfCallers } from "../reporting/promises.js";
import { NO_PROPERTY } from "./flow-machine.js";
import {
  compileScalar,
  evaluateScalar as evaluate,
} from "../shared/scalar-expression.js";
export { evaluateScalar as evaluate } from "../shared/scalar-expression.js";
import { machineScope } from "../shared/config.js";
import { entryChoices } from "../reporting/entry-choices.js";
import type { Machine } from "../language/ast.js";
import {
  blockedSymbols,
  entryDeclaration,
  type ProjectIR,
} from "../semantic/core.js";
export { entryDeclaration } from "../semantic/core.js";
import type { Scalar } from "../shared/operators.js";
import {
  compileFlow,
  flowGraph,
  graphMachine,
  flowSuccessors,
  initialFlowStates,
  graphDisplay,
  type FlowGraph,
  type FlowScope,
} from "./flow.js";
import { hash, hashPartsOf, json, type Span } from "../shared/identity.js";
import type { Untried } from "../shared/finding.js";
import { FlowUnsupported } from "./flow-program.js";
import { checkedMachine } from "./machine-data.js";
import { composeMachine, declaredEvents } from "./machine-compose.js";
import {
  machinePreflight,
  type MachinePreflight,
} from "./machine-preflight.js";
import { formatDuration } from "../language/lexer.js";
export type State = Record<string, Scalar>;
export interface GeneratedModel {
  flow?: {
    sourceId: string;
    definitionHash: string;
    scope: FlowScope;
    graph: FlowGraph;
  };
  hash: string;
  snapshotId: string;
  machine: Machine;
  variables: { source: string; span: Span }[];
  events: { source: string; index: number; span: Span }[];
  properties: { source: string; span: Span }[];
  assumptions: string[];
  takes: Taken[];
  /** And what is taken only where something is to happen at some time. */
  takesToHappen: Taken[];
  limits: Limit[];
  bounds: Record<string, string>;
}
function mappingFor(
  d: Machine,
): Pick<GeneratedModel, "variables" | "events" | "properties"> {
  const variables = [...d.states]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => ({ source: s.name, span: s.span })),
    events = [...d.events]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e, i) => ({ source: e.name, index: i, span: e.span })),
    properties = [...d.invariants]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ source: p.name, span: p.span }));
  return { variables, events, properties };
}
/** Identity of the lowered machine and its source mapping. */
function machineModelHash(m: Machine): string {
  // Each state, event and rule as its own text: a machine's whole text can
  // be longer than a string holds (a List state copies its `x in w` terms
  // into each append instance).
  const { states, events, invariants, ...rest } = m;
  return hashPartsOf(
    (function* () {
      yield json({ machine: rest, mapping: mappingFor(m) });
      for (const part of [...states, ...events, ...invariants])
        yield json(part);
    })(),
  );
}
function flowModelHash(model: GeneratedModel): string {
  return hash(machineModelHash(model.machine) + json(model.flow));
}
export type Preflight =
  | { kind: "supported"; model: GeneratedModel }
  | { kind: "unsupported" | "incomplete"; reasons: string[]; why?: Untried };
export function initial(m: Machine): State {
  return Object.fromEntries(
    m.states.map((s) => [s.name, evaluate(s.init, {})]),
  );
}
/** The checked domain of a state: Bool, `A|B|C` for an enum, or `min..max`. */
export function stateDomain(s: Machine["states"][number]): string {
  return s.values
    ? s.values.join("|")
    : s.type.name === "Bool"
      ? "Bool"
      : `${s.min}..${s.max}`;
}
export function domainValid(m: Machine, s: State): boolean {
  return m.states.every((v) =>
    v.values
      ? typeof s[v.name] === "string" && v.values.includes(s[v.name] as string)
      : v.type.name === "Bool"
        ? typeof s[v.name] === "boolean"
        : typeof s[v.name] === "bigint" &&
          v.min !== null &&
          v.max !== null &&
          (s[v.name] as bigint) >= v.min &&
          (s[v.name] as bigint) <= v.max,
  );
}
export function step(m: Machine, s: State, eventName: string | null): State {
  if (eventName === null) {
    if (m.events.some((e) => evaluate(e.guard, s) === true))
      throw Error("Stutter while event enabled");
    return { ...s };
  }
  const event = m.events.find((e) => e.name === eventName);
  if (!event || evaluate(event.guard, s) !== true)
    throw Error(`Disabled or unknown source event ${eventName}`);
  const next = { ...s };
  for (const u of event.updates) next[u.name] = evaluate(u.expr, s);
  return next;
}
/** step() for one enabled event, its updates compiled once: every update
 * reads the pre-state and unassigned variables keep their values. The caller
 * has established that the event's guard holds. */
export function compiledUpdates(
  event: Machine["events"][number],
): (s: State) => State {
  const updates = event.updates.map(
    (u) => [u.name, compileScalar(u.expr)] as const,
  );
  return (s) => {
    const next = { ...s };
    for (const [name, value] of updates) next[name] = value(s);
    return next;
  };
}
/** Validate the source declaration before a control or coverage search. */
export function requireMachineEntry(
  ir: ProjectIR,
  name: string,
  action: string,
  cover?: string,
): void {
  const entry = entryDeclaration(ir, name);
  if (!entry)
    throw Error(
      `Unknown or ambiguous machine ${name}. Available entries: ${entryChoices(ir).join(", ") || "none"}.`,
    );
  if (entry.kind !== "machine")
    throw Error(`${action} requires a machine entry.`);
  if (
    cover !== undefined &&
    !declaredEvents(ir, entry).some((e) => e.name === cover)
  )
    throw Error(
      `Unknown event ${cover} on ${entry.name}. Use a declared event name, qualified for a composed machine.`,
    );
}
export function unresolvedEntry(ir: ProjectIR, entry: string): Preflight {
  return {
    kind: "unsupported",
    reasons: [
      `Entry ${entry} is unknown or ambiguous. Available entries: ${entryChoices(ir).join(", ") || "none"}.`,
    ],
  };
}
export function lower(
  ir: ProjectIR,
  entry: string,
  scope: unknown = {},
): Preflight {
  const d = entryDeclaration(ir, entry);
  if (!d) return unresolvedEntry(ir, entry);
  if (blockedSymbols(ir).has(d.id))
    return {
      kind: "incomplete",
      reasons: ["Entry depends on a hole, parse error or typing error"],
      why: { isUnsettled: true },
    };
  if (d.kind === "flow") {
    try {
      const plan = compileFlow(ir, d.id, scope),
        graph = flowGraph(plan),
        machine = graphMachine(plan, graph);
      const adapted: ProjectIR = {
        ...ir,
        declarations: ir.declarations.map((x) => (x.id === d.id ? machine : x)),
        symbols: new Map(ir.symbols).set(d.id, machine),
      };
      const lowered = lower(adapted, d.id);
      if (lowered.kind !== "supported") return lowered;
      lowered.model.flow = {
        sourceId: d.id,
        definitionHash: hash(json(d)),
        scope: plan.scope,
        graph,
      };
      lowered.model.assumptions.push(
        ...graph.assumptions,
        "Finite source-state graph; no unbounded executions are represented",
      );
      const protocols = [...plan.protocols.keys()].flatMap((id) => {
        const machine = ir.symbols.get(id);
        return machine?.kind === "machine"
          ? [asMade(machine, composeMachine(ir, machine))]
          : [];
      });
      // Of the machine that it is run as, only what is true of a flow too.
      lowered.model.takes = [
        ...askedOfCallers(ir, d),
        ...[...plan.takes.values()].flat(),
        ...protocols.flatMap(({ takes }) => takes),
      ];
      const chosen = Object.keys({
        ...plan.scope.inputs,
        ...plan.scope.results,
      });
      lowered.model.limits = [
        ...lowered.model.limits,
        ...protocols.flatMap(({ limits }) => limits),
        ...(chosen.length ? [{ kind: "chosen-scope", names: chosen }] : []),
        ...(graph.assumptions.includes(NO_PROPERTY)
          ? [{ kind: "nothing-asked" }]
          : []),
      ];
      lowered.model.bounds = {
        ...lowered.model.bounds,
        sourceStates: String(graph.states.length),
        inputScope: json(plan.scope),
      };
      lowered.model.hash = flowModelHash(lowered.model);
      return lowered;
    } catch (error) {
      return {
        kind: "incomplete",
        reasons: [String(error)],
        ...(error instanceof FlowUnsupported &&
          error.why && { why: error.why }),
      };
    }
  }
  // The only other entry kind.
  return lowerMachine(ir, d as Machine, scope);
}
function lowerMachine(
  ir: ProjectIR,
  source: Machine,
  scope: unknown,
): Preflight {
  let preflight: MachinePreflight;
  try {
    preflight = machinePreflight(ir, source);
  } catch (error) {
    return {
      kind: "unsupported",
      reasons: [error instanceof Error ? error.message : String(error)],
    };
  }
  if (preflight.kind === "refused")
    return {
      kind: "unsupported",
      reasons: [...new Set(preflight.refusals.map((r) => r.message))],
    };
  const d = preflight.machine;
  const composed = composeMachine(ir, source);
  if (
    ir.machineCheckEntry !== source.id &&
    !composed.invariants.length &&
    !composed.liveness?.length
  )
    return {
      kind: "unsupported",
      reasons: [
        `${source.name} and the machines it composes have no rule (invariant or eventually) to check`,
      ],
    };
  try {
    if (!domainValid(d, initial(d)))
      return {
        kind: "incomplete",
        reasons: ["Initial state violates declared domains"],
      };
  } catch (e) {
    return { kind: "incomplete", reasons: [String(e)] };
  }
  const { variables, events, properties } = mappingFor(d),
    made = asMade(source, composed);
  const bounds = Object.fromEntries(
    d.states.map((s) => [s.name, stateDomain(s)]),
  );
  let scopeAssumptions: string[];
  try {
    scopeAssumptions = machineScope(scope, bounds);
  } catch (error) {
    return { kind: "incomplete", reasons: [String(error)] };
  }
  return {
    kind: "supported",
    model: {
      hash: machineModelHash(d),
      snapshotId: ir.snapshot.id,
      machine: d,
      variables,
      events,
      properties,
      assumptions: [
        d.liveness?.length
          ? "Events are atomic simultaneous updates; deadlock stutters; one finite machine instance"
          : "Events are atomic simultaneous updates; deadlock stutters; safety only; one finite machine instance",
        ...(d.clock
          ? [
              `Time passes by the event "clock tick", one clock step of ${formatDuration(d.clock.step)}${d.clock.guard ? " while the clock guard holds" : ""}; events take no time; durations are counted in steps${
                composed.states.some((s) => s.timer)
                  ? `; a timer at its bound + 1 step stands for "more than its bound" (${composed.states
                      .filter((s) => s.timer)
                      .map((s) => `${s.name} upto ${formatDuration(s.max!)}`)
                      .join(", ")})`
                  : ""
              }`,
            ]
          : []),
        ...(d.liveness?.length ? [fairness(source, d)] : []),
        ...(composed.params?.length
          ? [
              `Machine parameters fixed at ${composed.params.map((p) => `${p.name} = ${p.value}`).join(", ")}`,
            ]
          : []),
        ...(composed.states.length > source.states.length
          ? [
              `Composed with ${[...new Set(composed.states.flatMap((s) => (s.name.includes(".") ? [s.name.split(".")[0]!] : [])))].join(", ")}; their events interleave with ${source.name}'s`,
            ]
          : []),
        ...scopeAssumptions,
      ],
      takes: [
        { kind: "event-whole" },
        ...made.takes,
        ...scopeAssumptions.map((what) => ({ kind: "scenario", what })),
      ],
      takesToHappen: [
        { kind: "progress" },
        ...fairEventNames(d).map((name) => ({
          kind: "fair",
          of: source.id,
          span: d.events.find(
            (e) => e.fair && e.name.replace(/\(.*$/, "") === name,
          )!.span,
          what: name,
        })),
      ],
      limits: [{ kind: "one-instance" }, ...made.limits],
      bounds,
    },
  };
}
/** Group expanded event instances by the name used in the assumptions. */
export function fairEventNames(d: Machine): string[] {
  return [
    ...new Set(
      d.events.filter((e) => e.fair).map((e) => e.name.replace(/\(.*$/, "")),
    ),
  ];
}

/** What is taken and left out as the machine is made: the steps of its time, and
 * the sizes that it has. */
const asMade = (
  source: Machine,
  { clock, params }: Machine,
): { takes: Taken[]; limits: Limit[] } => ({
  takes: clock
    ? [
        {
          kind: "time-steps",
          of: source.id,
          span: clock.stepSpan,
          what: formatDuration(clock.step),
        },
      ]
    : [],
  limits: params?.length
    ? [
        {
          kind: "fixed-parameters",
          sizes: params.map(({ name, value }) => ({
            name,
            value: String(value),
          })),
        },
      ]
    : [],
});
/** The fairness that eventually rules rely on, stated with every result. */
function fairness(source: Machine, d: Machine): string {
  const fair = fairEventNames(d);
  return `Eventually rules assume progress: while some event is enabled, one of them happens; a state with no enabled event stays as it is. ${
    fair.length
      ? `Weak fairness for ${fair.join(", ")}: one that stays enabled happens eventually`
      : `No event of ${source.name} is fair`
  }; any other event may be postponed for ever.`;
}
export interface TraceState {
  values: State;
  event: number;
}
export interface DomainViolation {
  state: string;
  value: string;
  minimum: string;
  maximum: string;
  span: Span;
  declarationSpan: Span;
  event: string;
}
export function replay(
  model: GeneratedModel,
  trace: TraceState[],
  ir?: ProjectIR,
  goal: "violation" | "deadlock" = "violation",
): {
  valid: boolean;
  violated: string[];
  events: { operation: string; span: Span }[];
  domainViolations: DomainViolation[];
  reason: string | null;
} {
  const events: { operation: string; span: Span }[] = [];
  const domainViolations: DomainViolation[] = [];
  try {
    if (!trace.length) throw Error("Empty witness");
    const equal = (a: State, b: State): boolean =>
      model.variables.every((v) => a[v.source] === b[v.source]) &&
      Object.keys(a).length === Object.keys(b).length;
    if (
      trace[0]!.event !== -2 ||
      !equal(initial(model.machine), trace[0]!.values)
    )
      throw Error("Initial state mismatch");
    for (let i = 0; i < trace.length; i++) {
      const t = trace[i]!;
      if (i) {
        const event = model.events.find((e) => e.index === t.event);
        if (!event && t.event !== -1) throw Error("Invalid source event ID");
        const expected = step(
          model.machine,
          trace[i - 1]!.values,
          event?.source ?? null,
        );
        if (!equal(expected, t.values))
          throw Error("Source transition mismatch");
        if (event) events.push({ operation: event.source, span: event.span });
      }
      if (!domainValid(model.machine, t.values)) {
        if (model.flow || i === 0 || i !== trace.length - 1)
          throw Error(
            "Witness violates source data domain before its final source event",
          );
        const event = model.events.find((e) => e.index === t.event);
        const sourceEvent = model.machine.events.find(
          (e) => e.name === event?.source,
        );
        if (!sourceEvent) throw Error("Domain violation has no source event");
        for (const state of model.machine.states) {
          const value = t.values[state.name];
          if (state.type.name === "Bool" || state.values) continue;
          if (
            typeof value !== "bigint" ||
            state.min === null ||
            state.max === null
          )
            throw Error("Invalid source state value or domain");
          if (value >= state.min && value <= state.max) continue;
          const update = sourceEvent.updates.find((u) => u.name === state.name);
          if (!update) throw Error("Domain violation has no source assignment");
          domainViolations.push({
            state: state.name,
            value: String(value),
            minimum: String(state.min),
            maximum: String(state.max),
            span: update.expr.span,
            declarationSpan: state.span,
            event: sourceEvent.name,
          });
        }
        if (!domainViolations.length) throw Error("Invalid source data domain");
      }
    }
    if (model.flow) {
      if (!ir) throw Error("Source IR required for flow replay");
      const source = ir.symbols.get(model.flow.sourceId);
      if (source?.kind !== "flow") throw Error("Missing source flow");
      const plan = compileFlow(ir, source.id, model.flow.scope),
        graph = model.flow.graph;
      for (let i = 1; i < trace.length; i++) {
        const from = Number(trace[i - 1]!.values.state),
          to = Number(trace[i]!.values.state);
        if (from === 0) {
          if (
            !initialFlowStates(plan).some(
              (s) => json(s) === json(graph.states[to - 1]),
            )
          )
            throw Error("Flow initial state mismatch");
        } else if (
          trace[i]!.event !== -1 &&
          !flowSuccessors(plan, graph.states[from - 1]!).some(
            (edge) => json(edge.state) === json(graph.states[to - 1]),
          )
        )
          throw Error("Flow source-step mismatch");
      }
    }
    const last = trace.at(-1)!.values,
      violated = model.machine.invariants.flatMap((i) => {
        try {
          return evaluate(i.expr, last) !== true ? [i.name] : [];
        } catch (error) {
          if (domainViolations.length) return [];
          throw error;
        }
      });
    if (goal === "deadlock") {
      if (model.flow || domainViolations.length)
        throw Error("Expected a machine state within its declared domain");
      // The source permits a stutter exactly when no event is enabled.
      step(model.machine, last, null);
    } else if (!violated.length && !domainViolations.length)
      throw Error("Trace does not end in an invariant violation");
    return { valid: true, violated, events, domainViolations, reason: null };
  } catch (e) {
    return {
      valid: false,
      violated: [],
      events,
      domainViolations: [],
      reason: String(e),
    };
  }
}

export function sourceMappingValid(
  model: GeneratedModel,
  ir: ProjectIR,
): boolean {
  const source = ir.symbols.get(model.machine.id);
  if (model.flow) {
    if (
      source?.kind !== "flow" ||
      model.flow.sourceId !== source.id ||
      model.flow.definitionHash !== hash(json(source))
    )
      return false;
    try {
      const expected = graphMachine(
        compileFlow(ir, source.id, model.flow.scope),
        model.flow.graph,
      );
      return (
        model.snapshotId === ir.snapshot.id &&
        model.hash === flowModelHash(model) &&
        json(expected) === json(model.machine) &&
        json(mappingFor(expected)) ===
          json({
            variables: model.variables,
            events: model.events,
            properties: model.properties,
          })
      );
    } catch {
      return false;
    }
  }
  if (source?.kind !== "machine") return false;
  let expanded: Machine;
  try {
    expanded = checkedMachine(ir, source);
  } catch {
    return false;
  }
  return (
    model.snapshotId === ir.snapshot.id &&
    model.hash === machineModelHash(model.machine) &&
    machineModelHash(expanded) === model.hash &&
    json(mappingFor(expanded)) ===
      json({
        variables: model.variables,
        events: model.events,
        properties: model.properties,
      })
  );
}
export function displayTrace(
  model: GeneratedModel,
  trace: TraceState[],
): unknown {
  return model.flow
    ? trace.map((t) => ({
        event: t.event,
        values:
          t.values.state === 0n
            ? { status: "initializing" }
            : graphDisplay(
                model.flow!.graph.states[Number(t.values.state) - 1]!,
              ),
      }))
    : trace;
}
/** The model the built-in engines check, as JSON for `emit --target json`. */
export function modelDocument(ir: ProjectIR, model: GeneratedModel): string {
  return json({
    schema: "pymtheg.model/v1",
    snapshotId: model.snapshotId,
    modelHash: model.hash,
    machine: model.machine,
    variables: model.variables,
    events: model.events,
    properties: model.properties,
    assumptions: model.assumptions,
    bounds: model.bounds,
    ...(model.flow
      ? {
          flow: {
            sourceId: model.flow.sourceId,
            scope: model.flow.scope,
            sourceStates: model.flow.graph.states.map(graphDisplay),
          },
        }
      : {}),
    sources: ir.snapshot.sources.map((s) => ({ file: s.file, hash: s.hash })),
  });
}
