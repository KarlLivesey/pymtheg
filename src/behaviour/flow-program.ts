// SPDX-License-Identifier: MIT
// Flow programs: the explored state shapes and the compilation of
// structured flows into instruction lists with their protocol links.
import type { Taken } from "../shared/taken.js";
import type { Callable, Decl, Stmt, Machine } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import {
  blockedSymbols,
  callable,
  resourceResult,
  type ProjectIR,
} from "../semantic/core.js";
import type { Untried } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import type { Value, Environment } from "./values.js";
import { expandMachine } from "./machine-expand.js";
import { composeMachine } from "./machine-compose.js";
import type { PendingCall } from "./flow-protocol.js";
import { parseFlowScope, type FlowScope } from "./flow-scope.js";
export type { FlowScope } from "./flow-scope.js";
export class FlowUnsupported extends Error {
  constructor(
    message: string,
    readonly why?: Untried,
  ) {
    super(message);
  }
}
/** Statement kinds flow execution does not run yet: the stepper refuses
 * them where they are reached. */
export const unrunStatements: ReadonlySet<Stmt["kind"]> = new Set([
  "unknown",
  "move",
]);
export interface Instruction {
  op:
    | "statement"
    | "for-enter"
    | "for-test"
    | "for-next"
    | "retry-enter"
    | "retry-test"
    | "parallel"
    | "while-enter"
    | "while-test"
    | "recv-test"
    | "select"
    | "end";
  stmt: Stmt | null;
  next: number;
  yes?: number;
  no?: number;
  arms?: Record<string, { target: number; binding: string | null }>;
  loop?: number;
  /** A parallel block's branch entries, one per branch call. */
  branches?: number[];
  /** A select's arm entries, in arm order. */
  choices?: number[];
}
interface Program {
  flow: Callable;
  code: Instruction[];
  entry: number;
  cancel: number | null;
}
export interface Frame {
  owner: number;
  flow: string;
  pc: number;
  env: Environment;
  binding: string | null;
  lastTag: string | null;
  loops: Record<string, { index: bigint; values: Value[] | bigint }>;
  cancelling: boolean;
  pending?: PendingCall;
  /** Per parallel block (by instruction): the branches not yet started,
   * and the protocol calls submitted by branches and not yet answered. */
  parallel?: Record<
    string,
    {
      remaining: number[];
      pending: Record<string, PendingCall>;
      /** The branch running now, while one is. */
      running?: number;
    }
  >;
  /** Per parallel for (by instruction): the list read at entry, elements
   * not yet run, the first failing outcome, and the element running. */
  fanout?: Record<
    string,
    {
      /** The list's elements; absent for a count, whose elements are the
       * indices below `count`. */
      items?: Value[];
      count: bigint;
      /** Indices already started, in order: a compact remaining set. */
      started: bigint[];
      failure: Value | null;
      running: boolean;
      /** The element whose call is running (its index), while one is. */
      current?: string;
      /** Protocol calls submitted for elements and not yet answered. */
      pending?: Record<string, PendingCall>;
    }
  >;
  /** The next flow call is an iteration started after a failure: it may be
   * stopped at any point, running its own cancellation cleanup. */
  stopChild?: boolean;
  /** Per parallel block of branch blocks (by its join instruction): each
   * branch's next instruction and locals (at the join once it ended), the
   * branch taking a step (`active`), the locals from before the block, and
   * the channel keys its branches' `let`s made, which end at the join. */
  threads?: Record<
    string,
    {
      pcs: number[];
      envs: Environment[];
      active: number | null;
      outer: Environment;
      channels?: string[];
    }
  >;
  /** The flow's channels, by local name: queued values, capacity, closed. */
  channels?: Record<
    string,
    { items: Value[]; capacity: number; closed: boolean }
  >;
  /** This frame belongs to such an iteration; `stopping` once stopped. */
  stoppable?: boolean;
  stopping?: boolean;
}
export interface RuntimeResource {
  type: string;
  state: string;
  owner: number;
  settled: boolean;
}
export interface FlowState {
  protocols: Record<string, Environment>;
  resources: Record<string, RuntimeResource>;
  nextResource: number;
  nextOwner: number;
  frames: Frame[];
  status: "running" | "returned" | "cancelled" | "violated";
  result: Value;
  error: { code: string; message: string; span: Span; condition?: Span } | null;
}
/** What a step is where it does not run its statement: the flow is cancelled
 * there; one of several calls at once is stopped, or given up while it waits;
 * or what was asked before is answered. A step's operation is only for reading:
 * one can be called "cancel". */
export type StepKind = "cancelled" | "stopped" | "given-up" | "answered";
export interface FlowEdge {
  state: FlowState;
  operation: string;
  span: Span;
  /** Which way it goes from here, where the statement has more than one: the
   * answer of a condition, the arm of a match, the round of a loop. */
  went?: string;
  kind?: StepKind;
  /** Under which name an operation has given something back here. */
  gives?: LocalName;
}
/** A local by its flow, and by the branch of a parallel block that has it. */
export interface LocalName {
  flow: string;
  branch?: number;
  name: string;
}
export interface FlowProgram {
  ir: ProjectIR;
  entry: Callable;
  programs: ReadonlyMap<string, Program>;
  scope: FlowScope;
  assumptions: Set<string>;
  /** What was taken of each operation that was run, by its ID. */
  takes: Map<string, Taken[]>;
  protocols: Map<string, { machine: Machine; submits: Set<string> }>;
  operationProtocols: Map<string, string>;
  usedScope: Set<string>;
  /** The ends of each branch call's run already explored, by the call's
   * own part of the state it starts from (flow-runs.ts). */
  callRuns?: Map<string, FlowEdge[] | null>;
}
export interface FlowGraph {
  scopeIssues?: string[];
  states: FlowState[];
  initial: number[];
  edges: {
    from: number;
    to: number;
    operation: string;
    span: Span;
    went?: string;
    kind?: StepKind;
    gives?: LocalName;
  }[];
  assumptions: string[];
  entryId: string;
  /**
   * States where the flow can take no step and no path reaches a finished
   * state: it cannot complete (a call that is never submitted or answered).
   */
  blocked?: { state: number; message: string; span: Span }[];
}
function program(flow: Callable, ir: ProjectIR): Program {
  const code: Instruction[] = [];
  const add = (i: Instruction): number => (code.push(i), code.length - 1);
  const end = add({ op: "end", stmt: null, next: -1 });
  function block(body: Stmt[], next: number): number {
    for (const stmt of [...body].reverse()) {
      if (stmt.kind === "if") {
        next = add({
          op: "statement",
          stmt,
          next,
          yes: block(stmt.yes, next),
          no: block(stmt.no, next),
        });
      } else if (stmt.kind === "match") {
        const arms: Record<string, { target: number; binding: string | null }> =
          Object.create(null) as Record<
            string,
            { target: number; binding: string | null }
          >;
        for (const arm of stmt.arms)
          arms[arm.tag] = {
            target: block(arm.body, next),
            binding: arm.binding,
          };
        next = add({ op: "statement", stmt, next, arms });
      } else if (
        stmt.kind === "for" &&
        ir.info.get(nodeKey(stmt.count.span))?.type.kind === "channel"
      ) {
        // `for x in ch`: receives until the channel is closed and drained.
        const test = add({ op: "recv-test", stmt, next });
        code[test]!.yes = block(stmt.body, test);
        next = test;
      } else if (stmt.kind === "for") {
        const test = add({ op: "for-test", stmt, next }),
          increment = add({ op: "for-next", stmt, next: test, loop: test }),
          bodyEntry = block(stmt.body, increment);
        code[test]!.yes = bodyEntry;
        code[test]!.loop = test;
        next = add({ op: "for-enter", stmt, next: test, loop: test });
      } else if (stmt.kind === "while") {
        // The body returns to the test. A bounded loop counts iterations;
        // an unbounded one keeps no counter, so repeated states still close.
        const test = add({ op: "while-test", stmt, next }),
          bodyEntry = block(stmt.body, test);
        code[test]!.yes = bodyEntry;
        code[test]!.loop = test;
        next = stmt.bound
          ? add({ op: "while-enter", stmt, next: test, loop: test })
          : test;
      } else if (stmt.kind === "retry") {
        const test = add({ op: "retry-test", stmt, next }),
          bodyEntry = block(stmt.body, test);
        code[test]!.yes = bodyEntry;
        code[test]!.loop = test;
        next = add({
          op: "retry-enter",
          stmt,
          next: bodyEntry,
          no: next,
          loop: test,
        });
      } else if (stmt.kind === "select") {
        next = add({
          op: "select",
          stmt,
          next,
          choices: stmt.arms.map((arm) => block(arm.body, next)),
        });
      } else if (stmt.kind === "parallel") {
        // One instruction both starts and joins the block; each branch call
        // returns to it.
        const join = add({ op: "parallel", stmt, next });
        code[join]!.branches = stmt.body.map((b) =>
          b.kind === "branch"
            ? block(b.body, join)
            : add({ op: "statement", stmt: b, next: join }),
        );
        next = join;
      } else next = add({ op: "statement", stmt, next });
    }
    return next;
  }
  return {
    flow,
    code,
    entry: block(flow.body ?? [], end),
    cancel: flow.cancel ? block(flow.cancel, end) : null,
  };
}
/** One witness search on one typed project. The invalid source set excludes
 * holes because trials can confirm a violation before reaching a hole. */
export interface ProgramCache extends ProtocolChecks {
  readonly ir: ProjectIR;
  readonly invalidSource: ReadonlySet<string>;
  programs?: FlowProgram["programs"];
  lastEntry?: { name: string; matches: readonly Decl[] };
}

/** A witness search tries many inputs for one flow at a time. Keep every
 * match so the caller can still reject ambiguous names and duplicate IDs. */
export function entryCandidates(
  ir: ProjectIR,
  name: string,
  cache?: ProgramCache,
): readonly Decl[] {
  if (cache?.ir === ir && cache.lastEntry?.name === name)
    return cache.lastEntry.matches;
  const matches = ir.declarations.filter(
    (d) => d.id === name || d.name === name,
  );
  if (cache?.ir === ir) cache.lastEntry = { name, matches };
  return matches;
}

export function compileFlow(
  ir: ProjectIR,
  name: string,
  rawScope: unknown = {},
  inspection: {
    allowHoles?: boolean;
    programCache?: ProgramCache | undefined;
  } = {},
): FlowProgram {
  const entries = entryCandidates(ir, name, inspection.programCache);
  const entry = entries[0];
  if (entries.length !== 1 || entry?.kind !== "flow")
    throw new FlowUnsupported("Select a unique structured flow");
  const cache =
    inspection.programCache?.ir === ir ? inspection.programCache : undefined;
  const blocked =
    inspection.allowHoles && cache
      ? cache.invalidSource
      : blockedSymbols(ir, !inspection.allowHoles);
  if (blocked.has(entry.id))
    throw new FlowUnsupported("Flow has unresolved source/type dependencies");
  const scope = parseFlowScope(rawScope);
  if (typeof scope === "string") throw new FlowUnsupported(scope);
  let programs = cache?.programs;
  if (!programs) {
    programs = new Map(
      ir.declarations
        .filter((d): d is Callable => d.kind === "flow")
        .map((d) => [d.id, program(d, ir)]),
    );
    if (cache) cache.programs = programs;
  }
  return {
    ir,
    ...linkedProtocols(ir, entry, scope, cache),
    usedScope: new Set(),
    entry,
    programs,
    scope,
    takes: new Map(),
    assumptions: new Set([
      "Sequential structured flow semantics; abstract operation outcomes are contract assumptions; safety only",
    ]),
  };
}
/**
 * Why verify would not lower `flow` before running it (an operation it
 * reaches has external effects and no assumption or protocol, a protocol it
 * cannot use), or null: the refusal `compileFlow` gives, without compiling.
 */
export function flowLoweringRefusal(
  ir: ProjectIR,
  flow: Callable,
  checks: ProtocolChecks,
): FlowUnsupported | null {
  try {
    linkedProtocols(ir, flow, {}, checks);
    return null;
  } catch (error) {
    if (error instanceof FlowUnsupported) return error;
    throw error;
  }
}
/** Expanded protocol machines by machine id, or the refusal an expansion
 * gave: shared by the flows one check reads, so each expands once. */
type ProtocolExpansions = Map<string, Machine | FlowUnsupported>;
export interface ProtocolChecks {
  protocolIndex?: ReturnType<typeof protocolIndex>;
  /** Reports share expansions. Executable trials build their own. */
  expansions?: ProtocolExpansions;
}

/** Keep source order for refusals. Only these operations need a reachability walk. */
function protocolIndex(ir: ProjectIR) {
  const external: Callable[] = [],
    linked: Callable[] = [];
  for (const d of ir.declarations) {
    if (callable(d) && d.meta.protocol) linked.push(d);
    else if (
      d.kind === "op" &&
      !d.meta.atomic &&
      d.meta.effects.some((e) => !e.startsWith("state."))
    )
      external.push(d);
  }
  const next = new Map<string, string[]>();
  if (external.length || linked.length)
    for (const edge of ir.edges)
      if (edge.kind === "call" || edge.kind === "assumption") {
        const targets = next.get(edge.from);
        if (targets) targets.push(edge.to);
        else next.set(edge.from, [edge.to]);
      }
  return { external, linked, next };
}
/** The protocol machines the operations `entry` reaches are linked to, or
 * the reason one of those operations cannot be checked. */
function linkedProtocols(
  ir: ProjectIR,
  entry: Callable,
  scope: FlowScope,
  checks: ProtocolChecks = {},
): Pick<FlowProgram, "protocols" | "operationProtocols"> {
  const { external, linked, next } = (checks.protocolIndex ??=
    protocolIndex(ir));
  const protocols: FlowProgram["protocols"] = new Map(),
    operationProtocols = new Map<string, string>();
  if (!external.length && !linked.length)
    return { protocols, operationProtocols };
  const reachable = new Set<string>(),
    queue = [entry.id];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    queue.push(...(next.get(id) ?? []));
  }
  for (const d of external)
    if (reachable.has(d.id))
      throw new FlowUnsupported(
        `Operation ${d.name} has external effects: declare an explicit atomic assumption or link a protocol before behavioural checking`,
        { operation: d.name },
      );
  const expansions =
    checks.expansions ?? new Map<string, Machine | FlowUnsupported>();
  for (const d of linked)
    if (d.meta.protocol && reachable.has(d.id)) {
      const machine = ir.declarations.find(
        (m) =>
          m.kind === "machine" &&
          m.name === d.meta.protocol!.machine &&
          ir.edges.some((e) => e.from === d.id && e.to === m.id),
      );
      if (machine?.kind !== "machine")
        throw new FlowUnsupported("Unresolved operation protocol");
      if (
        machine.events.find((e) => e.name === d.meta.protocol!.submit)?.params
          ?.length
      )
        throw new FlowUnsupported(
          "A protocol submit event cannot take index binders yet",
        );
      // A resource result is a fresh one (`_` in an outcome), as an
      // abstract operation's created result is.
      if (
        resourceResult(ir, ir.types.get(nodeKey(d.result.span))) &&
        !d.meta.creates
      )
        throw new FlowUnsupported(`${d.name} must declare creates result`);
      if (scope.results?.[d.name])
        throw new FlowUnsupported(
          "Linked protocol outcomes cannot be replaced by a result scope",
        );
      const instance = protocols.get(machine.id) ?? {
        machine: expandProtocol(ir, machine, expansions),
        submits: new Set<string>(),
      };
      instance.submits.add(d.meta.protocol.submit);
      protocols.set(machine.id, instance);
      operationProtocols.set(d.id, machine.id);
    }
  return { protocols, operationProtocols };
}
function expandProtocol(
  ir: ProjectIR,
  machine: Machine,
  expansions: ProtocolExpansions,
): Machine {
  let expanded = expansions.get(machine.id);
  if (!expanded) {
    try {
      // Kept as written, not lowered to Nat codes: the machine's state, its
      // events and the operations' outcome guards are all evaluated with
      // flow values, where an enum variant is a tagged value and a record a
      // record.
      expanded = expandMachine(composeMachine(ir, machine));
    } catch (error) {
      expanded = new FlowUnsupported(String(error));
    }
    expansions.set(machine.id, expanded);
  }
  if (expanded instanceof FlowUnsupported) throw expanded;
  return expanded;
}
